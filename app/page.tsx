"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Escaner from "@/components/Escaner";
import ListadoEtiquetas, { type LineaUI } from "@/components/ListadoEtiquetas";
import SelectorSucursal from "@/components/SelectorSucursal";
import SelectorFormato from "@/components/SelectorFormato";
import CargaMasiva, { type ResultadoValidacion } from "@/components/CargaMasiva";
import PorContenedor from "@/components/PorContenedor";
import CampoCantidad from "@/components/CampoCantidad";
import type { ArticuloConPrecio, FormatoHoja, Sucursal } from "@/types";

type Modo = "escaneo" | "masivo" | "contenedor";

function formatearPrecio(v: number | null): string {
  return v === null ? "sin precio cargado" : `$${Math.round(v).toLocaleString("es-AR")}`;
}

const sinAcentos = (t: string) =>
  t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, "");

/**
 * Formato de hoja que se selecciona solo para cada sucursal (se puede cambiar a mano):
 * - Casa Moda (todas): A4 6x3,5 cm - Casa Moda
 * - Grand Bazaar: Ramos = A4 6x3,5 cm - Grand Bazaar; Quilmes, Moron, San Miguel y Cabildo = A4 2 columnas x 5 filas.
 * Para otras sucursales no definidas devuelve null (queda el primer formato de la lista).
 */
function formatoPredeterminadoId(s: Sucursal): string | null {
  if (s.marca === "Casa Moda") return "a4-6x35-cm";
  if (s.marca === "Grand Bazaar") {
    const n = sinAcentos(s.nombre);
    if (n === "ramos") return "a4-6x35-gb";
    if (["quilmes", "moron", "sanmiguel", "cabildo"].includes(n)) return "a4-2x5";
  }
  return null;
}

/** Beep corto de confirmacion: uno agudo = agregado; dos graves = ya estaba cargado. */
function sonarBeep(repetido: boolean) {
  try {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const tonos = repetido ? [330, 330] : [880];
    tonos.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(ctx.destination);
      const t0 = ctx.currentTime + i * 0.18;
      osc.start(t0);
      osc.stop(t0 + 0.12);
    });
    setTimeout(() => ctx.close().catch(() => {}), 800);
  } catch {
    // sin audio no pasa nada, queda el cartel visual
  }
}

export default function Home() {
  const [modo, setModo] = useState<Modo>("escaneo");

  const [lineas, setLineas] = useState<LineaUI[]>([]);
  const [sucursales, setSucursales] = useState<Sucursal[]>([]);
  const [formatos, setFormatos] = useState<FormatoHoja[]>([]);
  const [sucursalCodigo, setSucursalCodigo] = useState<number | null>(null);
  const [formatoId, setFormatoId] = useState<string | null>(null);
  const [usuario, setUsuario] = useState("");

  const [articuloEncontrado, setArticuloEncontrado] = useState<ArticuloConPrecio | null>(null);
  const [cantidadPendiente, setCantidadPendiente] = useState(1);
  const [aviso, setAviso] = useState<{ tipo: "error" | "info" | "ok"; texto: string } | null>(null);

  const [confirmacion, setConfirmacion] = useState<{
    descripcion: string;
    sku: string;
    cantidad: number;
    repetido: boolean;
  } | null>(null);
  const [escanerBloqueado, setEscanerBloqueado] = useState(false);
  // Copia siempre actual del listado, para saber la cantidad real dentro de handlers async.
  const lineasRef = useRef<LineaUI[]>([]);
  lineasRef.current = lineas;

  const [resultadoMasivo, setResultadoMasivo] = useState<ResultadoValidacion | null>(null);
  const [resultadoContenedor, setResultadoContenedor] = useState<ResultadoValidacion | null>(null);

  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [generando, setGenerando] = useState(false);
  const [enviando, setEnviando] = useState(false);

  // Se usa solo para decidir si se muestra el iframe de vista previa del PDF
  // (ver mas abajo, cerca de "Descargar PDF") -- arranca en false (asume
  // desktop) para que el primer render coincida entre servidor y cliente, y
  // se corrige apenas monta en el navegador.
  const [esMobile, setEsMobile] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    setEsMobile(mq.matches);
    const escuchar = (e: MediaQueryListEvent) => setEsMobile(e.matches);
    mq.addEventListener("change", escuchar);
    return () => mq.removeEventListener("change", escuchar);
  }, []);

  useEffect(() => {
    fetch("/api/sucursales")
      .then((r) => r.json())
      .then((data: Sucursal[]) => {
        setSucursales(data);
        if (data.length > 0) setSucursalCodigo(data[0].codigoSucursal);
      })
      .catch(() => setAviso({ tipo: "error", texto: "No se pudieron cargar las sucursales." }));

    fetch("/api/formatos")
      .then((r) => r.json())
      .then((data: FormatoHoja[]) => {
        setFormatos(data);
      })
      .catch(() => setAviso({ tipo: "error", texto: "No se pudieron cargar los formatos de hoja." }));
  }, []);

  const sucursalActual = useMemo(
    () => sucursales.find((s) => s.codigoSucursal === sucursalCodigo) ?? null,
    [sucursales, sucursalCodigo]
  );

  // Solo se ofrecen los formatos pensados para la marca de la sucursal elegida
  // (o formatos sin marca especifica, validos para cualquiera) -- evita, p.ej.,
  // que a Casa Moda le quede seleccionado un formato pensado para la etiqueta
  // mas grande de Grand Bazaar, que deja espacio en blanco de mas en la hoja.
  const formatosDisponibles = useMemo(
    () => formatos.filter((f) => !f.marca || f.marca === sucursalActual?.marca),
    [formatos, sucursalActual]
  );

  useEffect(() => {
    if (formatosDisponibles.length === 0) return;
    if (!formatosDisponibles.some((f) => f.id === formatoId)) {
      setFormatoId(formatosDisponibles[0].id);
    }
  }, [formatosDisponibles, formatoId]);

  // Formato de hoja predeterminado segun la sucursal (2026-12-17, pedido de Lucila): se
  // selecciona solo al elegir la sucursal (o al cargar la pagina), pero se puede cambiar a mano.
  useEffect(() => {
    if (!sucursalActual || formatosDisponibles.length === 0) return;
    const id = formatoPredeterminadoId(sucursalActual);
    if (id && formatosDisponibles.some((f) => f.id === id)) setFormatoId(id);
    // Solo al cambiar de sucursal o cuando terminan de cargar los formatos (no al elegir a mano).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sucursalCodigo, formatos]);

  function cambiarModo(nuevo: Modo) {
    setModo(nuevo);
    setAviso(null);
    setPdfUrl(null);
  }

  async function alEscanear(codigo: string) {
    setAviso(null);
    setPdfUrl(null);
    if (!sucursalCodigo) {
      setAviso({ tipo: "error", texto: "Elegí primero la sucursal (el precio depende de ella)." });
      return;
    }
    try {
      const params = new URLSearchParams({ sku: codigo, sucursalCodigo: String(sucursalCodigo) });
      const res = await fetch(`/api/articulos/buscar?${params}`);
      if (res.status === 404) {
        setAviso({ tipo: "error", texto: `No se encontró ningún artículo con el código ${codigo}.` });
        setArticuloEncontrado(null);
        return;
      }
      if (!res.ok) throw new Error("error de conexión");
      const articulo: ArticuloConPrecio = await res.json();
      setArticuloEncontrado(null);
      if (articulo.precioEfectivo === null && articulo.precioLista === null) {
        setAviso({
          tipo: "error",
          texto: `${articulo.descripcion} todavía no tiene ningún precio cargado en esta sucursal.`,
        });
        return;
      }
      // Se agrega directo al listado con 1 etiqueta (si ya estaba, suma 1).
      // La cantidad se puede cambiar despues desde el listado.
      const previa = lineasRef.current.find((l) => l.articulo.sku === articulo.sku);
      const nuevaCantidad = (previa?.cantidad ?? 0) + 1;
      setLineas((prev) => {
        const existe = prev.find((l) => l.articulo.sku === articulo.sku);
        if (existe) {
          return prev.map((l) => (l.articulo.sku === articulo.sku ? { ...l, cantidad: l.cantidad + 1 } : l));
        }
        return [...prev, { articulo, cantidad: 1 }];
      });
      // Confirmacion bien visible (cartel junto al escaner + fila resaltada + beep).
      // Si el articulo ya estaba cargado se avisa distinto (amarillo) para que se note.
      setConfirmacion({
        descripcion: articulo.descripcion,
        sku: articulo.sku,
        cantidad: nuevaCantidad,
        repetido: Boolean(previa),
      });
      sonarBeep(Boolean(previa));
      // Se pausa el escaner hasta que la persona toque "Escanear otro articulo":
      // evita sumar etiquetas de mas por escanear varias veces el mismo codigo.
      setEscanerBloqueado(true);
    } catch {
      setAviso({ tipo: "error", texto: "No se pudo consultar la base de artículos. Probá de nuevo." });
    }
  }

  function agregarAlListado() {
    if (!articuloEncontrado) return;
    if (articuloEncontrado.precioEfectivo === null && articuloEncontrado.precioLista === null) return;
    setLineas((prev) => {
      const existe = prev.find((l) => l.articulo.sku === articuloEncontrado.sku);
      if (existe) {
        return prev.map((l) =>
          l.articulo.sku === articuloEncontrado.sku ? { ...l, cantidad: l.cantidad + cantidadPendiente } : l
        );
      }
      return [...prev, { articulo: articuloEncontrado, cantidad: cantidadPendiente }];
    });
    setArticuloEncontrado(null);
    setCantidadPendiente(1);
    setPdfUrl(null);
  }

  function cambiarCantidad(sku: string, cantidad: number) {
    setLineas((prev) => prev.map((l) => (l.articulo.sku === sku ? { ...l, cantidad } : l)));
    setPdfUrl(null);
  }

  function eliminarLinea(sku: string) {
    setLineas((prev) => prev.filter((l) => l.articulo.sku !== sku));
    setPdfUrl(null);
  }

  function lineasParaApi() {
    if (modo === "masivo") return resultadoMasivo?.lineasValidas ?? [];
    if (modo === "contenedor") return resultadoContenedor?.lineasValidas ?? [];
    return lineas.map((l) => ({ sku: l.articulo.sku, cantidad: l.cantidad }));
  }

  function hayAlgoParaGenerar() {
    if (modo === "masivo") return (resultadoMasivo?.resumen.encontrados ?? 0) > 0;
    if (modo === "contenedor") return (resultadoContenedor?.resumen.encontrados ?? 0) > 0;
    return lineas.length > 0;
  }

  function leerListaHeader(res: Response, header: string): string[] {
    try {
      const crudo = res.headers.get(header);
      return crudo ? (JSON.parse(decodeURIComponent(crudo)) as string[]) : [];
    } catch {
      return [];
    }
  }

  async function generarPdf() {
    if (!hayAlgoParaGenerar() || !formatoId || !sucursalCodigo) return;
    setGenerando(true);
    setAviso(null);
    try {
      const res = await fetch("/api/etiquetas/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sucursalCodigo, formatoId, lineas: lineasParaApi() }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "No se pudo generar el PDF");
      }
      const faltantes = leerListaHeader(res, "X-Faltantes");
      const sinPrecio = leerListaHeader(res, "X-Sin-Precio");
      const blob = await res.blob();
      setPdfUrl(URL.createObjectURL(blob));
      if (faltantes.length > 0 || sinPrecio.length > 0) {
        setAviso({
          tipo: "info",
          texto: `El PDF se generó, pero se dejaron afuera: ${faltantes.length} código(s) no encontrado(s), ${sinPrecio.length} sin ningún precio cargado.`,
        });
      }
    } catch (err: any) {
      setAviso({ tipo: "error", texto: err.message || "No se pudo generar el PDF." });
    } finally {
      setGenerando(false);
    }
  }

  async function enviarPorEmail() {
    if (!sucursalCodigo || !formatoId || !hayAlgoParaGenerar()) return;
    setEnviando(true);
    setAviso(null);
    try {
      const res = await fetch("/api/envios/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sucursalCodigo,
          formatoId,
          usuario: usuario || "sin especificar",
          origen: modo,
          lineas: lineasParaApi(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "No se pudo enviar el mail");

      const avisoExtra =
        data.faltantes?.length || data.sinPrecio?.length
          ? ` (se dejaron afuera ${data.faltantes?.length ?? 0} no encontrado(s) y ${data.sinPrecio?.length ?? 0} sin ningún precio)`
          : "";

      setAviso({
        tipo: "ok",
        texto:
          (data.modoPrueba
            ? `Enviado en modo prueba a ${data.destinatario} (en vez de a ${sucursalActual?.nombre}).`
            : `Enviado a ${sucursalActual?.nombre} (${data.destinatario}).`) + avisoExtra,
      });
    } catch (err: any) {
      setAviso({ tipo: "error", texto: err.message || "No se pudo enviar el mail." });
    } finally {
      setEnviando(false);
    }
  }

  return (
    <main className="min-h-screen bg-gray-50 pb-16">
      <header className="border-b border-gray-200 bg-white">
        <div className="max-w-3xl mx-auto px-4 py-4 flex items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold text-gray-900">Etiquetas Amurrio</h1>
            <p className="text-xs text-gray-500">Sucursales Grand Bazaar y Casa Moda</p>
          </div>
          <div className="flex items-center gap-4 shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logos/grand-bazaar.png" alt="Grand Bazaar" className="h-8 w-auto" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logos/casa-moda.png" alt="Casa Moda" className="h-4 w-auto" />
          </div>
        </div>
      </header>

      <div className="max-w-3xl mx-auto px-4 py-6 space-y-4">
        {aviso && (
          <div
            className={
              "rounded-md px-4 py-3 text-sm " +
              (aviso.tipo === "error"
                ? "bg-red-50 text-red-700 border border-red-200"
                : aviso.tipo === "ok"
                ? "bg-green-50 text-green-700 border border-green-200"
                : "bg-gray-100 text-gray-700 border border-gray-200")
            }
          >
            {aviso.texto}
          </div>
        )}

        <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm space-y-3">
          <h2 className="text-sm font-semibold text-gray-700">Sucursal y formato</h2>
          <p className="text-xs text-gray-500">
            Cada etiqueta muestra los dos precios juntos: Efectivo (lista 6) y Lista (lista 2 o 3 según
            la sucursal) — no hay que elegir uno.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <SelectorSucursal sucursales={sucursales} valor={sucursalCodigo} onCambiar={setSucursalCodigo} />
            <SelectorFormato formatos={formatosDisponibles} valor={formatoId} onCambiar={setFormatoId} />
          </div>
          <label className="block">
            <span className="text-xs font-semibold text-gray-700">Tu nombre (para el historial)</span>
            <input
              value={usuario}
              onChange={(e) => setUsuario(e.target.value)}
              placeholder="Ej: María"
              className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </label>
        </div>

        <div className="flex gap-2 rounded-lg border border-gray-200 bg-white p-1 shadow-sm w-fit">
          <button
            type="button"
            onClick={() => cambiarModo("escaneo")}
            className={
              "rounded-md px-4 py-1.5 text-sm font-medium " +
              (modo === "escaneo" ? "bg-gray-900 text-white" : "text-gray-600 hover:bg-gray-100")
            }
          >
            Escanear
          </button>
          <button
            type="button"
            onClick={() => cambiarModo("masivo")}
            className={
              "rounded-md px-4 py-1.5 text-sm font-medium " +
              (modo === "masivo" ? "bg-gray-900 text-white" : "text-gray-600 hover:bg-gray-100")
            }
          >
            Carga masiva
          </button>
          <button
            type="button"
            onClick={() => cambiarModo("contenedor")}
            className={
              "rounded-md px-4 py-1.5 text-sm font-medium " +
              (modo === "contenedor" ? "bg-gray-900 text-white" : "text-gray-600 hover:bg-gray-100")
            }
          >
            Por contenedor
          </button>
        </div>

        {modo === "escaneo" ? (
          <>
            <Escaner
              onScan={alEscanear}
              bloqueado={escanerBloqueado}
              onDesbloquear={() => {
                setEscanerBloqueado(false);
                setConfirmacion(null);
              }}
            />

            {confirmacion && (
              <div
                className={
                  "rounded-lg border-2 px-4 py-3 text-sm " +
                  (confirmacion.repetido
                    ? "border-amber-400 bg-amber-50 text-amber-900"
                    : "border-green-500 bg-green-50 text-green-900")
                }
              >
                <p className="font-bold text-base">
                  {confirmacion.repetido
                    ? `⚠ Ya estaba cargado — ahora lleva ${confirmacion.cantidad} etiquetas`
                    : "✔ Agregado a la lista (1 etiqueta)"}
                </p>
                <p>
                  {confirmacion.descripcion} · <span className="font-mono">{confirmacion.sku}</span>
                </p>
                {confirmacion.repetido && (
                  <p className="text-xs mt-1">
                    Si fue sin querer, corregí la cantidad en el listado de abajo.
                  </p>
                )}
              </div>
            )}

            {articuloEncontrado && (
              <div className="rounded-lg border border-gray-900 bg-white p-4 shadow-sm">
                <p className="text-xs uppercase tracking-wide text-gray-400 mb-1">Artículo encontrado</p>
                <p className="font-semibold text-gray-900">{articuloEncontrado.descripcion}</p>
                <p className="text-sm text-gray-500 mb-3">
                  {articuloEncontrado.sku}
                  {sucursalActual?.precioUnico ? "" : ` · Efectivo ${formatearPrecio(articuloEncontrado.precioEfectivo)}`} · Lista{" "}
                  {formatearPrecio(articuloEncontrado.precioLista)}
                </p>
                <div className="flex items-end gap-3">
                  <label className="block">
                    <span className="text-xs font-semibold text-gray-700">Cantidad de etiquetas</span>
                    <CampoCantidad
                      autoFocus
                      valor={cantidadPendiente}
                      onCambiar={setCantidadPendiente}
                      onEnter={agregarAlListado}
                      className="mt-1 w-28 rounded-md border border-gray-300 px-3 py-2 text-sm"
                    />
                  </label>
                  <button
                    onClick={agregarAlListado}
                    disabled={articuloEncontrado.precioEfectivo === null && articuloEncontrado.precioLista === null}
                    className="rounded-md bg-gray-900 text-white text-sm font-medium px-4 py-2 hover:bg-gray-700 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Agregar
                  </button>
                  <button
                    onClick={() => setArticuloEncontrado(null)}
                    className="text-sm text-gray-500 px-2 py-2 hover:text-gray-800"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            )}

            <ListadoEtiquetas
              lineas={lineas}
              onCambiarCantidad={cambiarCantidad}
              onEliminar={eliminarLinea}
              precioUnico={Boolean(sucursalActual?.precioUnico)}
              resaltarSku={confirmacion?.sku ?? null}
            />
          </>
        ) : modo === "masivo" ? (
          <CargaMasiva
            sucursalCodigo={sucursalCodigo}
            resultado={resultadoMasivo}
            onResultado={setResultadoMasivo}
            onError={(texto) => setAviso({ tipo: "error", texto })}
          />
        ) : (
          <PorContenedor
            sucursalCodigo={sucursalCodigo}
            resultado={resultadoContenedor}
            onResultado={setResultadoContenedor}
            onError={(texto) => setAviso({ tipo: "error", texto })}
          />
        )}

        <div className="flex flex-wrap gap-3">
          <button
            onClick={generarPdf}
            disabled={!hayAlgoParaGenerar() || generando}
            className="rounded-md bg-gray-900 text-white text-sm font-medium px-5 py-2.5 hover:bg-gray-700 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {generando ? "Generando..." : "Generar PDF"}
          </button>
          <button
            onClick={enviarPorEmail}
            disabled={!pdfUrl || enviando}
            className="rounded-md bg-white border border-gray-900 text-gray-900 text-sm font-medium px-5 py-2.5 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {enviando ? "Enviando..." : "Enviar por email"}
          </button>
        </div>

        {pdfUrl && (
          <div className="rounded-lg border border-gray-200 bg-white p-2 shadow-sm space-y-2">
            {/* Botones de descarga/apertura directa: en Chrome de Android la vista previa
                de abajo (iframe con blob:) no siempre renderiza el PDF -- muestra una
                tarjeta rota con un nombre de archivo al azar. Estos dos links sí funcionan
                en cualquier navegador, mobile o desktop, y no dependen de esa vista previa. */}
            <div className="flex flex-wrap gap-2 px-1 pt-1">
              <a
                href={pdfUrl}
                download="etiquetas.pdf"
                className="rounded-md bg-gray-900 text-white text-sm font-medium px-4 py-2 hover:bg-gray-700 inline-block"
              >
                Descargar PDF
              </a>
              <a
                href={pdfUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-md bg-white border border-gray-900 text-gray-900 text-sm font-medium px-4 py-2 hover:bg-gray-100 inline-block"
              >
                Abrir en pestaña nueva
              </a>
            </div>
            {/* La vista previa embebida (iframe) solo se muestra en pantallas grandes.
                En el celular, mostrarla automaticamente dispara en Chrome/Android un
                cartel nativo "Abrir con..." que puede llegar a tapar la pantalla y
                trabar la interaccion con el resto de la app -- pasó en la prueba real
                con las sucursales (2026-09-16). Los dos botones de arriba sí funcionan
                bien en cualquier dispositivo porque no se abren solos, hace falta tocarlos. */}
            {!esMobile && <iframe src={pdfUrl} className="w-full h-[70vh] rounded" title="Vista previa del PDF" />}
          </div>
        )}
      </div>
    </main>
  );
}
