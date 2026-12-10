"use client";

import { useEffect, useRef, useState } from "react";

interface Props {
  onScan: (codigo: string) => void;
  /** true = escaner pausado (tras agregar un articulo): ignora lecturas hasta que se lo reactive. */
  bloqueado?: boolean;
  onDesbloquear?: () => void;
}

const ID_CAMARA = "lector-camara";

function esIOS(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

/**
 * Un solo componente atiende las dos formas de "escanear" que pidio Lucila:
 * - Lector USB en PC: se comporta como un teclado, asi que alcanza con un
 *   input siempre enfocado que dispara onScan al apretar Enter.
 * - Camara en celular/tablet: boton para activarla, usa html5-qrcode.
 */
export default function Escaner({ onScan, bloqueado = false, onDesbloquear }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [camaraActiva, setCamaraActiva] = useState(false);
  const bloqueadoRef = useRef(bloqueado);
  bloqueadoRef.current = bloqueado;
  // Si la camara estaba prendida al pausar, se vuelve a prender al reactivar.
  const camaraEstabaActiva = useRef(false);
  const camaraActivaRef = useRef(false);
  camaraActivaRef.current = camaraActiva;

  useEffect(() => {
    if (bloqueado) {
      camaraEstabaActiva.current = camaraActivaRef.current;
      if (camaraActivaRef.current) setCamaraActiva(false);
      if (temporizadorRef.current) clearTimeout(temporizadorRef.current);
      tiemposRef.current = [];
      largoPrevioRef.current = 0;
      if (inputRef.current) inputRef.current.value = "";
    } else {
      if (camaraEstabaActiva.current) {
        camaraEstabaActiva.current = false;
        setCamaraActiva(true);
      } else {
        setTimeout(() => inputRef.current?.focus(), 50);
      }
    }
  }, [bloqueado]);
  const [errorCamara, setErrorCamara] = useState<string | null>(null);
  // Ultimo texto que llego del lector/teclado/camara (ayuda a ver que manda realmente el lector).
  const [ultimoLeido, setUltimoLeido] = useState<string | null>(null);
  const scannerRef = useRef<any>(null);
  const ultimoCodigoRef = useRef<{ codigo: string; ts: number }>({ codigo: "", ts: 0 });
  // Para lectores USB que NO mandan Enter al final (2026-10-05): se detecta que el texto
  // entro "como lo escribe un lector" (muy rapido) y se envia solo tras una pausa corta.
  const tiemposRef = useRef<number[]>([]);
  const largoPrevioRef = useRef(0);
  const temporizadorRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Mantiene el foco en el input para que el lector USB siempre pueda "escribir" ahi.
  useEffect(() => {
    if (!camaraActiva) inputRef.current?.focus();

    const reenfocar = (e: MouseEvent) => {
      if (camaraActiva) return;
      const target = e.target as HTMLElement | null;
      // No robar el foco si el clic fue sobre otro control interactivo
      // (los <select> de sucursal/formato, otros inputs, botones...): si no,
      // el desplegable se abre y se cierra solo porque el foco vuelve
      // inmediatamente al input del lector apenas se lo toca.
      if (target?.closest("select, input, textarea, button, a")) return;
      inputRef.current?.focus();
    };
    document.addEventListener("click", reenfocar);
    return () => document.removeEventListener("click", reenfocar);
  }, [camaraActiva]);

  function emitirCodigo(codigo: string) {
    // Escaner pausado: se ignora cualquier lectura (evita sumar etiquetas por escanear de nuevo).
    if (bloqueadoRef.current) return;
    // Saca el prefijo AIM que agregan algunos lectores (ej. "]C1" delante de BYM1131280).
    const limpio = codigo.trim().replace(/^\][A-Za-z][0-9A-Za-z]/, "").trim();
    if (!limpio) return;
    setUltimoLeido(limpio);
    // Evita doble lectura del mismo codigo en menos de 1.5s (tipico si la
    // camara sigue enfocada sobre la misma etiqueta).
    const ahora = Date.now();
    if (ultimoCodigoRef.current.codigo === limpio && ahora - ultimoCodigoRef.current.ts < 1500) return;
    ultimoCodigoRef.current = { codigo: limpio, ts: ahora };
    onScan(limpio);
  }

  function alEnviarInput(e: React.FormEvent) {
    e.preventDefault();
    if (temporizadorRef.current) clearTimeout(temporizadorRef.current);
    tiemposRef.current = [];
    largoPrevioRef.current = 0;
    if (inputRef.current) {
      emitirCodigo(inputRef.current.value);
      inputRef.current.value = "";
    }
  }

  function alEscribir() {
    const input = inputRef.current;
    if (!input) return;
    const largo = input.value.length;
    const ahora = Date.now();
    // Un lector escribe el codigo entero en milisegundos (tecla por tecla muy rapido,
    // o pegado de golpe); una persona tipeando no llega a ese ritmo.
    const pegadoDeGolpe = largo - largoPrevioRef.current >= 6;
    largoPrevioRef.current = largo;
    tiemposRef.current.push(ahora);
    if (tiemposRef.current.length > 40) tiemposRef.current.shift();
    if (temporizadorRef.current) clearTimeout(temporizadorRef.current);
    temporizadorRef.current = setTimeout(() => {
      const valor = inputRef.current?.value ?? "";
      const t = tiemposRef.current;
      const rapido = t.length >= 6 && (t[t.length - 1] - t[0]) / (t.length - 1) <= 60;
      if (valor.trim().length >= 4 && (rapido || pegadoDeGolpe)) {
        tiemposRef.current = [];
        largoPrevioRef.current = 0;
        emitirCodigo(valor);
        if (inputRef.current) inputRef.current.value = "";
      }
    }, 150);
  }

  function activarCamara() {
    setErrorCamara(null);
    // Solo pide mostrar el contenedor; el arranque real de la camara
    // ocurre en el useEffect de abajo, una vez que el div ya esta
    // visible en pantalla (ver comentario ahi).
    setCamaraActiva(true);
  }

  function detenerCamara() {
    setCamaraActiva(false);
  }

  // Arranca/para la camara reaccionando a camaraActiva en vez de hacerlo
  // dentro del handler del boton. Esto es clave: html5-qrcode necesita que
  // el div #lector-camara ya este visible (no display:none) en el momento
  // de llamar a start(), porque calcula el tamano del recuadro de escaneo
  // en base al tamano del contenedor. Antes se llamaba a start() con el
  // div todavia oculto y recien despues se lo mostraba, lo que rompia el
  // calculo y la camara no llegaba a leer codigos (sobre todo en celulares).
  useEffect(() => {
    if (!camaraActiva) return;
    let cancelado = false;

    // iPhone/iPad (2026-12-08): html5-qrcode lee mal los codigos de barras en iOS (decodifica
    // un recuadro chico y reducido, y iOS no tiene el lector nativo de barras). Ahi se usa
    // @zxing/library con un ciclo propio: cada ~100 ms toma un cuadro del video (reducido a
    // max. 1280 px de ancho para no trabar el celular) y lo decodifica. En Android/PC
    // sigue todo exactamente igual que antes (html5-qrcode).
    if (esIOS()) {
      let stream: MediaStream | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;
      (async () => {
        try {
          const Z = await import("@zxing/library");
          if (cancelado) return;
          const contenedor = document.getElementById(ID_CAMARA);
          if (!contenedor) return;
          contenedor.innerHTML = "";
          const video = document.createElement("video");
          video.setAttribute("playsinline", "true");
          video.setAttribute("muted", "true");
          video.muted = true;
          video.style.width = "100%";
          video.style.display = "block";
          video.style.maxHeight = "340px";
          video.style.objectFit = "cover";
          contenedor.appendChild(video);

          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          });
          if (cancelado) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          // Enfoque continuo si el telefono lo permite (si no, se ignora).
          try {
            await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ focusMode: "continuous" } as any] });
          } catch {}
          video.srcObject = stream;
          await video.play();

          const hints = new Map();
          hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [
            Z.BarcodeFormat.EAN_13,
            Z.BarcodeFormat.EAN_8,
            Z.BarcodeFormat.UPC_A,
            Z.BarcodeFormat.UPC_E,
            Z.BarcodeFormat.CODE_128,
            Z.BarcodeFormat.CODE_39,
          ]);
          hints.set(Z.DecodeHintType.TRY_HARDER, true);
          const lector = new Z.MultiFormatReader();
          lector.setHints(hints);
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d", { willReadFrequently: true } as any) as CanvasRenderingContext2D | null;

          const ciclo = () => {
            if (cancelado) return;
            try {
              const vw = video.videoWidth;
              const vh = video.videoHeight;
              if (ctx && vw > 0 && vh > 0) {
                const escala = Math.min(1, 1280 / vw);
                canvas.width = Math.round(vw * escala);
                canvas.height = Math.round(vh * escala);
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                const fuente = new Z.HTMLCanvasElementLuminanceSource(canvas);
                const bitmap = new Z.BinaryBitmap(new Z.HybridBinarizer(fuente));
                const resultado = lector.decode(bitmap);
                if (resultado) emitirCodigo(resultado.getText());
              }
            } catch {
              // No encontro un codigo en este cuadro (lo normal mientras enfoca): se sigue intentando.
            }
            timer = setTimeout(ciclo, 100);
          };
          ciclo();
        } catch (err) {
          console.error(err);
          if (!cancelado) {
            setErrorCamara(
              "No se pudo abrir la cámara. Revisá los permisos de Safari (Ajustes > Safari > Cámara) y abrí la app directamente desde Safari, no desde WhatsApp u otra app."
            );
            setCamaraActiva(false);
          }
        }
      })();
      return () => {
        cancelado = true;
        if (timer) clearTimeout(timer);
        try {
          stream?.getTracks().forEach((t) => t.stop());
        } catch {}
        const c = document.getElementById(ID_CAMARA);
        if (c) c.innerHTML = "";
        setTimeout(() => inputRef.current?.focus(), 50);
      };
    }

    (async () => {
      try {
        const { Html5Qrcode } = await import("html5-qrcode");
        if (cancelado) return;
        const instancia = new Html5Qrcode(ID_CAMARA);
        scannerRef.current = instancia;
        await instancia.start(
          { facingMode: "environment" },
          { fps: 10, qrbox: { width: 260, height: 140 } },
          (textoDecodificado: string) => emitirCodigo(textoDecodificado),
          () => {} // errores de lectura frame a frame, se ignoran (es normal mientras enfoca)
        );
        if (cancelado) {
          try {
            await instancia.stop();
          } catch {}
          try {
            instancia.clear();
          } catch {}
        }
      } catch (err) {
        console.error(err);
        if (!cancelado) {
          setErrorCamara("No se pudo abrir la cámara. Revisá los permisos del navegador.");
          setCamaraActiva(false);
        }
      }
    })();

    return () => {
      cancelado = true;
      scannerRef.current
        ?.stop()
        .catch(() => {})
        .finally(() => {
          try {
            scannerRef.current?.clear();
          } catch {}
        });
      setTimeout(() => inputRef.current?.focus(), 50);
    };
  }, [camaraActiva]);

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between gap-3 mb-3">
        <h2 className="text-sm font-semibold text-gray-700">Escanear artículo</h2>
        <button
          type="button"
          onClick={camaraActiva ? detenerCamara : activarCamara}
          disabled={bloqueado}
          className="text-xs font-medium px-3 py-1.5 rounded-md bg-gray-900 text-white hover:bg-gray-700 disabled:opacity-40"
        >
          {camaraActiva ? "Apagar cámara" : "Usar cámara"}
        </button>
      </div>

      {errorCamara && <p className="text-sm text-red-600 mb-2">{errorCamara}</p>}

      {/*
        min-height fijo: html5-qrcode mide el tamaño del contenedor apenas
        arranca, ANTES de insertar el video adentro. Si el div todavía no
        tiene alto (porque está vacío y depende del contenido para crecer),
        esa medición da 0 y en varios celulares (Samsung Internet, Chrome
        Android) la cámara queda "prendida" pero el video nunca se ve.
      */}
      <div
        id={ID_CAMARA}
        className={camaraActiva ? "mb-3 rounded-md overflow-hidden" : "hidden"}
        style={camaraActiva ? { minHeight: 280 } : undefined}
      />

      <form onSubmit={alEnviarInput}>
        <input
          ref={inputRef}
          onInput={alEscribir}
          autoFocus
          disabled={bloqueado}
          className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900 disabled:bg-gray-100 disabled:text-gray-400"
          placeholder={
            bloqueado
              ? "Escáner pausado — tocá “Escanear otro artículo”"
              : "Escaneá con el lector o escribí el código y apretá Enter"
          }
        />
      </form>
      {bloqueado && (
        <button
          type="button"
          onClick={onDesbloquear}
          className="mt-3 w-full rounded-md bg-gray-900 text-white text-sm font-semibold px-4 py-3 hover:bg-gray-700"
        >
          Escanear otro artículo
        </button>
      )}
      {ultimoLeido && (
        <p className="mt-2 text-xs text-gray-600">
          Último código leído: <span className="font-mono font-semibold">{ultimoLeido}</span> ({ultimoLeido.length} caracteres)
        </p>
      )}
      <p className="mt-2 text-xs text-gray-500">
        En PC: hacé clic en cualquier parte de la pantalla y usá el lector — no hace falta tocar nada más.
      </p>
    </div>
  );
}
