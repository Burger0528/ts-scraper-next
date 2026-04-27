import axios from "axios";
import prisma from "@/lib/db";
import { ArrendamientoNormalizado } from "@/types/scraping";

/**
 * SERVICIO DE SCRAPING DE ARRENDAMIENTOS
 * --------------------------------------
 * Soporta dos modos automáticamente según la URL guardada en el panel admin:
 *
 *   A) FINCA RAÍZ  → si la URL contiene "fincaraiz.com.co"
 *      Hace un POST con el body oficial que usa la web de Finca Raíz,
 *      agrega headers de navegador para pasar Cloudflare, y navega la
 *      estructura anidada: data.hits.hits[]._source.listing
 *
 *   B) GENÉRICO    → cualquier otra URL
 *      Hace un GET simple y espera un array JSON plano (modo anterior).
 *
 * Flujo general en ambos casos:
 *   1) Obtenemos los datos crudos de la fuente.
 *   2) Normalizamos cada item al formato de nuestra tabla Arrendamiento.
 *   3) Validamos: precio > 0 y título no vacío.
 *   4) Guardamos en la BD usando upsert (no duplica si ya existe la urlFuente).
 */

// ---------------------------------------------------------------------------
// TIPOS
// ---------------------------------------------------------------------------

// Tipo genérico para fuentes que devuelven arrays planos (modo B).
interface ItemCrudo {
    title?: string;
    titulo?: string;
    name?: string;
    price?: number | string;
    precio?: number | string;
    location?: string;
    ubicacion?: string;
    city?: string;
    description?: string;
    descripcion?: string;
    url?: string;
    link?: string;
    permalink?: string;
    id?: number | string;
    // MercadoLibre
    address?: { city_name?: string; state_name?: string };
    attributes?: Array<{ id: string; value_name?: string | null }>;
    thumbnail?: string;
    image?: string;
    imagen?: string;
    photo?: string;
    pictures?: Array<{ url?: string; secure_url?: string }>;
}

// Tipo que describe el objeto "listing" dentro de cada hit de Finca Raíz.
// Solo mapeamos los campos que nos interesan; el resto lo ignoramos.
interface FincaRaizListing {
    title?: string;
    description?: string;
    link?: string;
    price?: {
        amount?: number;
        label?: string;    // ej: "$ 2.500.000"
    };
    locations?: {
        cities?: Array<{ name?: string }>;
        neighbourhoods?: Array<{ name?: string }>;
        departments?: Array<{ name?: string }>;
    };
    property_type?: { name?: string };
    // Las fotos vienen en un array; tomamos la primera.
    images?: Array<{ url?: string; image?: string }>;
    cover_photo?: string;
    photos?: Array<{ url?: string }>;
}

// ---------------------------------------------------------------------------
// PAYLOAD Y HEADERS DE FINCA RAÍZ
// ---------------------------------------------------------------------------

/**
 * Body exacto que envía la web de Finca Raíz al buscar arriendos de casas.
 * Parámetros clave:
 *   operation_type_id: 2  → arriendo (1 = venta)
 *   property_type_id: [1] → casas
 *   rows: 21              → cantidad de resultados
 *   currencyID: 4         → pesos colombianos (COP)
 */
const FINCARAIZ_BODY = {
    variables: {
        rows: 21,
        params: {
            page: 1,
            order: 2,
            bedroomsExactMode: false,
            bathroomsExactMode: false,
            operation_type_id: 2,
            property_type_id: [1],
            locations: [],
            currencyID: 4,
            m2Currency: 4,
            source: 10,
            query: "",
        },
    },
};

/**
 * Headers que simulan un navegador real para no ser bloqueados por Cloudflare.
 * Sin estos headers el servidor devuelve 403 Forbidden.
 */
const FINCARAIZ_HEADERS = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/plain, */*",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Origin": "https://www.fincaraiz.com.co",
    "Referer": "https://www.fincaraiz.com.co/",
};

// ---------------------------------------------------------------------------
// NORMALIZADORES
// ---------------------------------------------------------------------------

/**
 * Convierte un "listing" de Finca Raíz al formato de nuestra BD.
 *
 * La respuesta de Finca Raíz tiene esta forma anidada:
 *   respuesta.data.hits.hits[i]._source.listing
 *
 * Dentro de "listing" los campos más importantes son:
 *   title            → nombre del inmueble
 *   price.amount     → precio como número
 *   price.label      → precio como texto formateado ("$ 2.500.000")
 *   locations        → ciudad, barrio, departamento
 *   description      → descripción larga
 *   link             → URL relativa o absoluta del anuncio
 *   images[0].url    → foto principal
 */
function normalizarFincaRaiz(listing: FincaRaizListing): ArrendamientoNormalizado | null {
    // 1. Título
    const titulo = listing.title?.trim() || "";

    // 2. Precio: primero intentamos el número, luego parseamos el label de texto.
    let precio = listing.price?.amount ?? 0;
    if (!precio && listing.price?.label) {
        // El label viene como "$ 2.500.000" → quitamos todo lo que no sea dígito o punto
        precio = parseFloat(listing.price.label.replace(/[^\d.]/g, "")) || 0;
    }

    // 3. URL del anuncio: si viene relativa la completamos con el dominio base.
    const linkRaw = listing.link || "";
    const urlFuente = linkRaw.startsWith("http")
        ? linkRaw
        : `https://www.fincaraiz.com.co${linkRaw}`;

    // 4. Ubicación: preferimos barrio + ciudad, si no solo ciudad o departamento.
    const ciudad = listing.locations?.cities?.[0]?.name || "";
    const barrio = listing.locations?.neighbourhoods?.[0]?.name || "";
    const depto = listing.locations?.departments?.[0]?.name || "";
    const ubicacion = [barrio, ciudad, depto].filter(Boolean).join(", ") || undefined;

    // 5. Foto principal (Finca Raíz puede usar distintos campos según versión de la API).
    const imagen =
        listing.cover_photo ||
        listing.images?.[0]?.url ||
        listing.images?.[0]?.image ||
        listing.photos?.[0]?.url ||
        undefined;

    return {
        titulo,
        precio,
        ubicacion,
        descripcion: listing.description || undefined,
        imagen,
        urlFuente,
    };
}

/**
 * Convierte un item genérico (modo B) al formato de nuestra BD.
 * Soporta distintos nombres de campo en español e inglés.
 */
function normalizarGenerico(item: ItemCrudo, urlFuente: string): ArrendamientoNormalizado | null {
    const titulo = item.titulo || item.title || item.name || "";

    const precioRaw = item.precio ?? item.price ?? 0;
    const precio =
        typeof precioRaw === "string"
            ? parseFloat(precioRaw.replace(/[^\d.]/g, ""))
            : Number(precioRaw);

    const urlItem =
        item.url || item.link || item.permalink || `${urlFuente}#${item.id ?? titulo}`;

    const ciudad = item.address?.city_name || item.address?.state_name;
    const ubicacion = item.ubicacion || item.location || item.city || ciudad;

    const atributos = item.attributes
        ?.filter((a) => a.value_name)
        .map((a) => a.value_name)
        .join(" · ");
    const descripcion = item.descripcion || item.description || atributos;

    const imagen =
        item.imagen ||
        item.image ||
        item.photo ||
        item.thumbnail ||
        item.pictures?.[0]?.secure_url ||
        item.pictures?.[0]?.url ||
        undefined;

    return {
        titulo: titulo.trim(),
        precio: isNaN(precio) ? 0 : precio,
        ubicacion,
        descripcion,
        imagen,
        urlFuente: urlItem,
    };
}

// ---------------------------------------------------------------------------
// VALIDACIÓN
// ---------------------------------------------------------------------------

/**
 * Un arrendamiento es válido si tiene título, precio > 0 y urlFuente.
 * Los inválidos se cuentan como "descartados" en el resumen del scraping.
 */
function esValido(item: ArrendamientoNormalizado): boolean {
    if (!item.titulo || item.titulo.length === 0) return false;
    if (!item.precio || item.precio <= 0) return false;
    if (!item.urlFuente) return false;
    return true;
}

// ---------------------------------------------------------------------------
// FUNCIÓN PRINCIPAL
// ---------------------------------------------------------------------------

/**
 * Ejecuta el scraping para UNA fuente.
 * Detecta automáticamente si es Finca Raíz o una fuente genérica.
 */
export async function ejecutarScraping(url: string): Promise<{ guardados: number; descartados: number }> {
    let guardados = 0;
    let descartados = 0;
    let items: ArrendamientoNormalizado[] = [];

    // -----------------------------------------------------------------------
    // MODO A: FINCA RAÍZ
    // -----------------------------------------------------------------------
    if (url.includes("fincaraiz.com.co")) {
        /**
         * Finca Raíz usa un endpoint POST con un body JSON específico.
         * La respuesta tiene esta estructura anidada:
         *   { data: { hits: { hits: [ { _source: { listing: { ... } } } ] } } }
         *
         * NOTA SOBRE CLOUDFLARE:
         * Si ves un error 403 desde el servidor pero funciona en Postman con los
         * mismos headers, es porque Cloudflare está bloqueando IPs de servidores.
         * En ese caso las opciones son:
         *   1. Probar con un proxy residencial (ej: BrightData, Oxylabs).
         *   2. Cambiar a la API pública de MercadoLibre:
         *      https://api.mercadolibre.com/sites/MCO/search?category=MCO1467&limit=50
         */
        let respuesta;
        try {
            respuesta = await axios.post(url, FINCARAIZ_BODY, {
                headers: FINCARAIZ_HEADERS,
                timeout: 15000,
            });
        } catch (err: unknown) {
            // Si Cloudflare o el servidor rechazan la petición, mostramos
            // exactamente qué devolvió para poder diagnosticar el problema.
            const axiosErr = err as { response?: { status?: number; data?: unknown } };
            console.log("[FincaRaiz] Error en la petición:");
            console.log("  status:", axiosErr.response?.status);
            console.log("  response.data:", JSON.stringify(axiosErr.response?.data).slice(0, 800));
            throw err;
        }

        // Log de diagnóstico: status y primeros 800 chars de la respuesta.
        console.log("[FincaRaiz] status:", respuesta.status);
        console.log("[FincaRaiz] respuesta.data (800 chars):", JSON.stringify(respuesta.data).slice(0, 800));

        // Navegamos la estructura anidada de forma defensiva.
        // Si algo no existe, hits quedará vacío y no romperá la app.
        const hits = respuesta.data?.data?.hits?.hits;

        if (!Array.isArray(hits)) {
            // Si la estructura es distinta a la esperada el log de arriba
            // ya mostró qué llegó; aquí solo paramos limpiamente.
            console.log("[FincaRaiz] No se encontró data.hits.hits en la respuesta.");
            return { guardados: 0, descartados: 0 };
        }

        // Extraemos el "listing" de cada hit y normalizamos.
        for (const hit of hits) {
            const listing: FincaRaizListing = hit?._source?.listing;
            if (!listing) { descartados++; continue; }

            const normalizado = normalizarFincaRaiz(listing);
            if (!normalizado || !esValido(normalizado)) { descartados++; continue; }

            items.push(normalizado);
        }

    // -----------------------------------------------------------------------
    // MODO B: FUENTE GENÉRICA (GET + array JSON plano)
    // -----------------------------------------------------------------------
    } else {
        const respuesta = await axios.get(url, { timeout: 10000 });

        // La API puede devolver un array directo o envolverlo en una propiedad.
        const datos: ItemCrudo[] = Array.isArray(respuesta.data)
            ? respuesta.data
            : (respuesta.data?.data ||
               respuesta.data?.results ||
               respuesta.data?.items ||
               []);

        for (const item of datos) {
            const normalizado = normalizarGenerico(item, url);
            if (!normalizado || !esValido(normalizado)) { descartados++; continue; }
            items.push(normalizado);
        }
    }

    // -----------------------------------------------------------------------
    // GUARDAR EN BD (igual para ambos modos)
    // upsert = "actualiza si existe, crea si no". Evita duplicados por urlFuente.
    // -----------------------------------------------------------------------
    for (const normalizado of items) {
        await prisma.arrendamiento.upsert({
            where: { urlFuente: normalizado.urlFuente },
            update: {
                titulo: normalizado.titulo,
                precio: normalizado.precio,
                ubicacion: normalizado.ubicacion,
                descripcion: normalizado.descripcion,
                imagen: normalizado.imagen,
            },
            create: normalizado,
        });
        guardados++;
    }

    return { guardados, descartados };
}

// ---------------------------------------------------------------------------

/**
 * Ejecuta el scraping de TODAS las fuentes activas en la BD.
 * Lo usa el cron job y también el endpoint manual del panel admin.
 */
export async function ejecutarScrapingDeTodasLasFuentes() {
    const fuentes = await prisma.scrapingFuente.findMany({ where: { activo: true } });
    const resultados: Array<{ fuente: string; guardados: number; descartados: number; error?: string }> = [];

    for (const fuente of fuentes) {
        try {
            const { guardados, descartados } = await ejecutarScraping(fuente.url);
            resultados.push({ fuente: fuente.nombre, guardados, descartados });
        } catch (error: unknown) {
            const mensaje = error instanceof Error ? error.message : "Error desconocido";
            resultados.push({ fuente: fuente.nombre, guardados: 0, descartados: 0, error: mensaje });
        }
    }

    return resultados;
}
