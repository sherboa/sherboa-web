// Este módulo gestiona el análisis de videos mediante la API de Sherboa.

import { updateCharts } from "./charts.js";
import { setAnalysisData } from "./downloads.js";
import { initVideoSync } from "./video-sync.js";

const API_URL = "https://api.sherboa.com";
const FALLBACK_FPS = 30;  // Valor predeterminado de FPS si no se puede obtener de los metadatos del video

const form = document.getElementById("vmaf-form");
const analyzingMessage = document.getElementById("analyzing-message");

const referenceInput = document.getElementById("reference-video");
const distortedInput = document.getElementById("distorted-video");
const submitButton = form.querySelector('button[type="submit"]');

const syncControls = [  // Controles de sincronización que se deshabilitan durante el análisis
    document.getElementById("sync-offset"),
    document.getElementById("sync-frame-back"),
    document.getElementById("sync-frame-forward"),
    document.getElementById("sync-reset")
];

let preparationPromise = Promise.resolve();  // Promesa que representa la preparación de los videos; se resuelve cuando se completan las solicitudes de /prepare y se actualiza el estado de sincronización
let isPreparing = false;
let isAnalyzing = false;
let previousSyncControlStates = null;

function updateBusyControls() {  // Actualiza el estado de los controles de selección de archivos y sincronización según si se está preparando o analizando los videos; deshabilita los controles durante estas operaciones y restaura su estado anterior cuando se completan
    const filesBusy = isPreparing || isAnalyzing;

    referenceInput.disabled = filesBusy;
    distortedInput.disabled = filesBusy;
    submitButton.disabled = filesBusy;

    if (isAnalyzing && previousSyncControlStates === null) {  // Guarda el estado actual de los controles de sincronización antes de deshabilitarlos durante el análisis
        previousSyncControlStates = syncControls.map(
            (control) => control.disabled
        );

        syncControls.forEach((control) => {  // Deshabilita los controles de sincronización durante el análisis para evitar cambios en el offset mientras se procesan los videos
            control.disabled = true;
        });
    }

    if (!isAnalyzing && previousSyncControlStates !== null) {  // Restaura el estado anterior de los controles de sincronización después de que se completa el análisis
        syncControls.forEach((control, index) => {
            control.disabled = previousSyncControlStates[index];
        });

        previousSyncControlStates = null;
    }
}

function setPreparationBusy(isBusy) {  // Actualiza el estado de preparación y llama a updateBusyControls para reflejar los cambios en los controles de selección de archivos y sincronización
    isPreparing = isBusy;
    updateBusyControls();
}

function setAnalysisBusy(isBusy) {  // Actualiza el estado de análisis y llama a updateBusyControls para reflejar los cambios en los controles de selección de archivos y sincronización
    isAnalyzing = isBusy;
    updateBusyControls();
}


async function readJsonResponse(response) {  // Lee la respuesta de una solicitud fetch y devuelve un objeto JSON; si la respuesta no es JSON, devuelve un objeto vacío
    try {
        return await response.json();
    } catch {
        return {};
    }
}

function sleep(milliseconds) {  // Devuelve una promesa que se resuelve después de un retraso especificado en milisegundos; útil para esperar entre consultas periódicas al estado de un Job
    return new Promise((resolve) => {
        setTimeout(resolve, milliseconds);
    });
}


// ---------------------------------------------------------
// 1. Obtener referencias a los elementos HTML.
// ---------------------------------------------------------

const referenceThumbnail = document.getElementById("reference-thumbnail");
const distortedThumbnail = document.getElementById("distorted-thumbnail");
const thumbnailsMessage = document.getElementById("thumbnails-message");

const vmafResult = document.getElementById("vmaf-result");
const psnrResult = document.getElementById("psnr-result");
const ssimResult = document.getElementById("ssim-result");

// ---------------------------------------------------------
// 2. Estado de la sincronización y las miniaturas.
// ---------------------------------------------------------

let preparedVideoData = null;
let preparationRequestId = 0;
const thumbnailRequestIds = new WeakMap();  // Identifica cada solicitud de miniatura para descartar errores de cargas anteriores

const videoSync = initVideoSync({  // Inicializa los controles de sincronización; el callback actualiza las miniaturas cuando cambia el offset o el timestamp
    onChange(syncState) {
        if (!syncState || !preparedVideoData) {
            hideThumbnails();
            return;
        }

        showThumbnails(
            preparedVideoData,
            syncState.referenceTime,
            syncState.distortedTime,
            syncState.distortedInRange
        );
    }
});

if (!videoSync) {  // Si el módulo no pudo inicializarse, se evita que falle el resto del script
    console.error("Unable to initialize video synchronization.");
}

// ---------------------------------------------------------
// 3. Gestión de las miniaturas.
// ---------------------------------------------------------

function hideThumbnails() {  // Oculta y limpia las miniaturas para evitar mostrar imágenes de un análisis anterior
    referenceThumbnail.hidden = true;
    distortedThumbnail.hidden = true;

    referenceThumbnail.removeAttribute("src");
    distortedThumbnail.removeAttribute("src");
}

function getThumbnailFilename(timestamp) {  // Convierte un timestamp en el nombre de la miniatura correspondiente; la API genera una miniatura por segundo, comenzando por el segundo cero
    const thumbnailIndex = Math.max(1, Math.round(timestamp) + 1);

    return `thumbnail_${String(thumbnailIndex).padStart(4, "0")}.jpg`;
}

function setThumbnailSource(thumbnail, thumbnailUrl) {  // Actualiza la miniatura y evita que un error de carga anterior oculte una imagen más reciente
    if (thumbnail.getAttribute("src") === thumbnailUrl) {
        return;
    }

    const requestId =
        (thumbnailRequestIds.get(thumbnail) || 0) + 1;

    thumbnailRequestIds.set(thumbnail, requestId);

    thumbnail.src = thumbnailUrl;

    thumbnail.decode().catch(() => {
        if (thumbnailRequestIds.get(thumbnail) === requestId) {
            thumbnail.hidden = true;
        }
    });
}

function showThumbnails(analysisData, referenceTimestamp, distortedTimestamp, distortedInRange) {  // Muestra las miniaturas correspondientes a los timestamps de referencia y distorsionado, si están disponibles; evita solicitar nuevamente una imagen que ya está cargada o solicitada
    if (
        !analysisData?.thumbnails_available ||
        !analysisData.analysis_id
    ) {
        hideThumbnails();
        return;
    }

    const thumbnailBaseUrl =
        `${API_URL}/thumbnails/${analysisData.analysis_id}`;  // La API genera miniaturas en dos carpetas separadas: "reference" y "distorted", cada una con un conjunto de imágenes numeradas por segundo

    const referenceFilename =
        getThumbnailFilename(referenceTimestamp);  // La miniatura de referencia siempre se solicita, ya que el timestamp de referencia se establece en cero al iniciar la sincronización

    const referenceUrl =
        `${thumbnailBaseUrl}/reference/${referenceFilename}`;

    setThumbnailSource(referenceThumbnail, referenceUrl);  // Actualiza la miniatura de referencia y evita que un error de carga anterior oculte una imagen más reciente

    referenceThumbnail.hidden = false;  // Muestra la miniatura de referencia, ya que siempre se solicita

    if (  // Si el offset deja el timestamp fuera del video distorsionado, se oculta su miniatura y se evita solicitar un archivo inexistente
        !distortedInRange ||
        !Number.isFinite(distortedTimestamp) ||
        distortedTimestamp < 0
    ) {
        distortedThumbnail.hidden = true;
        distortedThumbnail.removeAttribute("src");
        return;
    }

    const distortedFilename =
        getThumbnailFilename(distortedTimestamp);

    const distortedUrl =
        `${thumbnailBaseUrl}/distorted/${distortedFilename}`;

    setThumbnailSource(distortedThumbnail, distortedUrl);

    distortedThumbnail.hidden = false;
}

async function prepareVideos() {  // Esta función se ejecuta cuando se seleccionan ambos archivos de video; envía los videos a la API para capturar miniaturas y obtener metadatos, y actualiza el estado de la sincronización
    const referenceVideo =
        document.getElementById("reference-video").files[0];

    const distortedVideo =
        document.getElementById("distorted-video").files[0];

    const requestId = ++preparationRequestId;  // Cada selección invalida las solicitudes de preparación anteriores

    preparedVideoData = null;
    hideThumbnails();
    if (vmafResult.textContent === "please select both videos.") {
        vmafResult.textContent = "";
    }
    thumbnailsMessage.hidden = true;
    thumbnailsMessage.textContent = "";
    thumbnailsMessage.classList.remove("blinking");

    if (videoSync) {  // Si el módulo de sincronización está disponible, se limpia su estado y metadatos para evitar que queden datos de un análisis anterior
        videoSync.clearMetadata();
    }

    if (!referenceVideo || !distortedVideo) {  // Si no se han seleccionado ambos archivos, se cancela la preparación y se ocultan las miniaturas
        setPreparationBusy(false);
        return;
    }

    setPreparationBusy(true);  // Deshabilita los controles de selección de archivos mientras se prepara la solicitud

    thumbnailsMessage.textContent = "capturing thumbnails, please wait...";
    thumbnailsMessage.hidden = false;
    thumbnailsMessage.classList.add("blinking");

    const formData = new FormData();
    formData.append("reference", referenceVideo);
    formData.append("distorted", distortedVideo);

    try {  // Se envían los videos a la API para capturar miniaturas y obtener metadatos; si la respuesta es exitosa, se actualiza el estado de la sincronización y se muestran las miniaturas correspondientes
        const response = await fetch(`${API_URL}/prepare`, {
            method: "POST",
            body: formData
        });

        const data = await response.json();

        if (requestId !== preparationRequestId) {  // Ignora respuestas correspondientes a una selección anterior
            return;
        }

        if (!response.ok) {  // Si la respuesta de la API indica un error, se muestra un mensaje de error y se ocultan las miniaturas
            console.error(
                "video preparation failed:",
                data.detail || "unknown error"
            );

            thumbnailsMessage.textContent =
                "thumbnail capture failed, please check the videos and try again.";  // Muestra un mensaje de error si la preparación del video falla
            thumbnailsMessage.classList.remove("blinking");
            return;
        }

        preparedVideoData = data;

        thumbnailsMessage.hidden = true;
        thumbnailsMessage.textContent = "";
        thumbnailsMessage.classList.remove("blinking");

        const referenceDuration = Number(data.video?.duration);
        const distortedDuration = Number(data.distorted_video?.duration);
        const referenceFps = Number(data.video?.fps);

        if (  // Si los metadatos de los videos están completos, se actualiza el estado de la sincronización y se establece el tiempo de referencia en cero
            videoSync &&
            Number.isFinite(referenceDuration) &&
            referenceDuration > 0 &&
            Number.isFinite(distortedDuration) &&
            distortedDuration > 0
        ) {  // Si los metadatos de los videos están completos, se actualiza el estado de la sincronización y se establece el tiempo de referencia en cero
            videoSync.setVideoMetadata({
                referenceDuration,
                distortedDuration,
                fps: referenceFps
            });

            videoSync.setReferenceTime(0);
        } else {  // Si los metadatos de los videos no están completos, se deshabilitan los controles de sincronización y se muestra un mensaje de advertencia
            console.warn(
                "prepared video metadata is incomplete; synchronization controls remain disabled."  // Muestra una advertencia si los metadatos de los videos preparados están incompletos
            );

            thumbnailsMessage.textContent =
                "video preparation incomplete, please check the selected videos and try again.";  // Muestra un mensaje de advertencia si la preparación del video es incompleta
            thumbnailsMessage.classList.remove("blinking");
            thumbnailsMessage.hidden = false;
        }
        } catch (error) {
        if (requestId === preparationRequestId) {  // Solo se muestra el error si la solicitud actual es la más reciente; de lo contrario, se ignora para evitar mostrar un error de una selección anterior
            console.error("unable to prepare videos:", error);  // Muestra un mensaje de error si la preparación del video falla debido a un error de red o de la API

            thumbnailsMessage.textContent =
                "unable to capture thumbnails, please check your connection and try again.";
            thumbnailsMessage.classList.remove("blinking");
            thumbnailsMessage.hidden = false;
        }
    } finally {
        if (requestId === preparationRequestId) {  // Solo se restablece el estado de preparación si la solicitud actual es la más reciente; de lo contrario, se ignora para evitar sobrescribir un estado más reciente
            setPreparationBusy(false);
        }
    }
}

// ---------------------------------------------------------
// 4. Preparar los videos cuando se seleccionan ambos archivos.
// ---------------------------------------------------------

referenceInput.addEventListener("change", () => {
    preparationPromise = prepareVideos();
});

distortedInput.addEventListener("change", () => {
    preparationPromise = prepareVideos();
});

// ---------------------------------------------------------
// 5. Formato de timestamps.
// ---------------------------------------------------------

function formatTimestamp(seconds) {  // Convierte un valor de tiempo en segundos a un formato legible HH:MM:SS.mmm, con ceros a la izquierda y tres decimales para los milisegundos
    const safeSeconds = Math.max(0, seconds);
    const minutes = Math.floor(safeSeconds / 60);
    const remainingSeconds = (safeSeconds % 60).toFixed(3);

    return `${String(minutes).padStart(2, "0")}:${String(
        Number(remainingSeconds).toFixed(3)
    ).padStart(6, "0")}`;
}

// ---------------------------------------------------------
// 6. Ejecutar el análisis asincrónico.
// ---------------------------------------------------------

form.addEventListener("submit", async (event) => {
    event.preventDefault();

    const referenceVideo = referenceInput.files[0];
    const distortedVideo = distortedInput.files[0];

    if (!referenceVideo || !distortedVideo) {
        vmafResult.textContent = "please select both videos.";
        return;
    }

    // Captura el offset que se enviará al worker
    const offset = videoSync ? videoSync.getOffset() : 0;

    setAnalysisBusy(true);

    analyzingMessage.textContent = "preparing videos, please wait...";
    analyzingMessage.classList.add("analyzing");

    try {
        // Espera a que termine la preparación de los videos
        await preparationPromise;

        if (!preparedVideoData) {
            throw new Error(
                "video preparation failed, please select the videos again."
            );
        }

        // Crea el Job asincrónico
        const formData = new FormData();

        formData.append("reference", referenceVideo);
        formData.append("distorted", distortedVideo);
        formData.append("format", "json");
        formData.append("offset", offset);

        analyzingMessage.textContent = "submitting analysis...";

        const createResponse = await fetch(`${API_URL}/jobs`, {
            method: "POST",
            body: formData
        });

        const jobData = await readJsonResponse(createResponse);

        if (!createResponse.ok) {
            throw new Error(
                jobData.detail || "unable to create analysis job."
            );
        }

        const jobId = jobData.job_id;

        if (!jobId) {
            throw new Error("the server did not return a job ID.");
        }

        // Consulta periódicamente el estado del Job
        let completed = false;

        while (!completed) {
            const statusResponse = await fetch(
                `${API_URL}/jobs/${encodeURIComponent(jobId)}`
            );

            const statusData = await readJsonResponse(statusResponse);

            if (!statusResponse.ok) {
                throw new Error(
                    statusData.detail || "unable to retrieve job status."
                );
            }

            switch (statusData.status) {  // Actualiza el mensaje de estado según el estado del Job; si el Job falla, se lanza un error; si el Job se completa, se sale del bucle
                case "queued":
                    analyzingMessage.textContent =
                        "analysis queued, waiting for worker...";
                    break;

                case "processing":
                    analyzingMessage.textContent =
                        "analyzing videos, please wait...";
                    break;

                case "completed":
                    completed = true;
                    break;

                case "failed":
                    throw new Error(
                        statusData.error || "analysis failed."
                    );

                default:
                    throw new Error("unknown analysis job status.");
            }

            if (!completed) {  // Si el Job no se ha completado, espera 2 segundos antes de consultar nuevamente el estado
                await sleep(2000);
            }
        }

        // Recupera los resultados cuando el Job termina
        analyzingMessage.textContent = "retrieving analysis results...";

        const resultResponse = await fetch(
            `${API_URL}/jobs/${encodeURIComponent(jobId)}/result`
        );

        const metrics = await readJsonResponse(resultResponse);

        if (!resultResponse.ok) {
            throw new Error(
                metrics.detail || "unable to retrieve analysis results."
            );
        }

        // Combina los resultados con los metadatos de /prepare
        const data = {
            ...preparedVideoData,
            ...metrics,
            offset
        };

        // Conserva los resultados para gráficos y descargas
        setAnalysisData(data);

        document.getElementById("download-vmaf-chart").hidden = false;
        document.getElementById("download-psnr-chart").hidden = false;
        document.getElementById("download-ssim-chart").hidden = false;
        document.getElementById("download-data-container").hidden = false;

        vmafResult.textContent = `VMAF
        mean: ${data.vmaf.mean}
        min: ${data.vmaf.min}
        max: ${data.vmaf.max}`;

        psnrResult.textContent = `PSNR [dB]
        mean: ${data.psnr.mean}
        min: ${data.psnr.min}
        max: ${data.psnr.max}`;

        ssimResult.textContent = `SSIM
        global (all): ${data.ssim["global (all)"]}
        y: ${data.ssim.y}
        u: ${data.ssim.u}
        v: ${data.ssim.v}`;

        const analysisOffset = Number(data.offset);  // El offset de sincronización se utiliza para calcular el tiempo de referencia en el video distorsionado, y se ajusta para que no sea negativo al establecer el tiempo de referencia en cero
        const referenceStart = Math.max(0, -analysisOffset);  // El tiempo de referencia en el video distorsionado se calcula sumando el offset al tiempo de referencia en el video original, y se ajusta para que no sea negativo al establecer el tiempo de referencia en cero

        updateCharts(data, (frameIndex) => {  // Callback para actualizar el tiempo de referencia en el video distorsionado cuando se selecciona un frame en los gráficos; se calcula a partir del índice del frame y el FPS reportado por la API, o un valor predeterminado si no está disponible
            const reportedFps = Number(data.video?.fps);

            const referenceFps =
                Number.isFinite(reportedFps) && reportedFps > 0
                    ? reportedFps
                    : FALLBACK_FPS;

            if (videoSync) {  // Si el módulo de sincronización está disponible, se actualiza el tiempo de referencia en el video distorsionado cuando se selecciona un frame en los gráficos
                videoSync.setReferenceTime(
                    referenceStart + frameIndex / referenceFps
                );
            }
        });

        if (videoSync && preparedVideoData) {  // Si el módulo de sincronización está disponible y los metadatos de los videos están completos, se actualiza el estado de la sincronización y se establece el tiempo de referencia en cero
            videoSync.setReferenceTime(referenceStart);
        }

    } catch (error) {  // Muestra un mensaje de error si el análisis falla en cualquier etapa, ya sea al crear el Job, consultar su estado o recuperar los resultados
        console.error("analysis failed:", error);

        vmafResult.textContent =
            error instanceof TypeError
                ? "unable to connect to the server."
                : error.message || "analysis failed.";

    } finally {
        setAnalysisBusy(false);  // Restaura los controles de selección de archivos y sincronización después de que el análisis termina, independientemente de si fue exitoso o fallido

        analyzingMessage.classList.remove("analyzing");
        analyzingMessage.textContent = "";
    }
});
