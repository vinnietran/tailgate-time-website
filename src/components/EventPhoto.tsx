import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { getBlob, getDownloadURL, ref } from "firebase/storage";
import { storage } from "../lib/firebase";

function inferMimeTypeFromValue(value: string) {
  const lower = value.toLowerCase();
  if (lower.includes(".png")) return "image/png";
  if (lower.includes(".webp")) return "image/webp";
  if (lower.includes(".gif")) return "image/gif";
  if (lower.includes(".heic")) return "image/heic";
  return "image/jpeg";
}

const canBrowserDecodeBlob = async (blob: Blob) =>
  await new Promise<boolean>((resolve) => {
    const objectUrl = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(true);
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(false);
    };
    image.src = objectUrl;
  });

const blobLooksLikeHeif = async (blob: Blob) => {
  try {
    const buffer = await blob.slice(0, 128).arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 12) return false;

    const toAscii = (start: number, length: number) =>
      Array.from(bytes.slice(start, start + length))
        .map((byte) => String.fromCharCode(byte))
        .join("");

    const fileTypeBox = toAscii(4, 4).toLowerCase();
    if (fileTypeBox !== "ftyp") return false;

    const header = toAscii(8, Math.max(0, bytes.length - 8)).toLowerCase();
    return /(heic|heix|hevc|heim|heis|mif1|msf1)/.test(header);
  } catch {
    return false;
  }
};

const convertHeifBlobWithHeicTo = async (blob: Blob) => {
  try {
    const converterModule = await import("heic-to");
    const convertHeic = converterModule.heicTo as (args: {
      blob: Blob;
      type: string;
      quality?: number;
    }) => Promise<Blob>;
    const convertedBlob = await convertHeic({
      blob,
      type: "image/jpeg",
      quality: 0.92
    });
    if (!(convertedBlob instanceof Blob)) return null;
    const convertedDecodable = await canBrowserDecodeBlob(convertedBlob);
    return convertedDecodable ? convertedBlob : null;
  } catch {
    return null;
  }
};

const convertHeifBlobWithHeic2Any = async (blob: Blob) => {
  try {
    const converterModule = await import("heic2any");
    const convertHeicToAny = converterModule.default as (
      options: Record<string, unknown>
    ) => Promise<Blob | Blob[]>;
    const converted = await convertHeicToAny({
      blob,
      toType: "image/jpeg",
      quality: 0.92
    });
    const convertedBlob = Array.isArray(converted) ? converted[0] : converted;
    if (!(convertedBlob instanceof Blob)) return null;
    const convertedDecodable = await canBrowserDecodeBlob(convertedBlob);
    return convertedDecodable ? convertedBlob : null;
  } catch {
    return null;
  }
};

const convertBlobToJpegIfNeeded = async (blob: Blob) => {
  const alreadyDecodable = await canBrowserDecodeBlob(blob);
  if (alreadyDecodable) return blob;
  const looksLikeHeif = await blobLooksLikeHeif(blob);
  if (!looksLikeHeif) return null;

  const convertedWithHeicTo = await convertHeifBlobWithHeicTo(blob);
  if (convertedWithHeicTo) return convertedWithHeicTo;

  return await convertHeifBlobWithHeic2Any(blob);
};

// Already usable links must stay byte-for-byte intact. Changing a signed URL
// can invalidate its signature and also bypass a warm browser cache.
function directSource(source: string) {
  return /^(?:https?:\/\/|\/(?!\/)|blob:|data:image\/)/i.test(source) ? source : null;
}

function storageReference(source: string) {
  if (!storage) return null;
  try {
    // The SDK understands Storage paths, gs:// references and Firebase URLs.
    if (/^https?:/i.test(source)) {
      const host = new URL(source).hostname;
      if (host !== "firebasestorage.googleapis.com" && host !== "storage.googleapis.com") return null;
    } else if (/^(?:\/|[a-z]+:)/i.test(source) && !/^gs:\/\//i.test(source)) {
      return null;
    }
    return ref(storage, source);
  } catch {
    return null;
  }
}

// Only a failed image or an unresolved Storage path needs a second request.
// Some iPhone uploads are HEIF even when the file extension says JPEG.
async function recoverPhoto(source: string, url: string | null, signal: AbortSignal) {
  let blob: Blob | null = null;
  if (url && /^https?:/i.test(url)) {
    try {
      const response = await fetch(url, { signal, credentials: "omit" });
      if (response.ok) blob = await response.blob();
    } catch {
      // A download token may have expired. Try the signed-in Storage SDK below.
    }
  }
  if (signal.aborted) return null;
  // A legacy Firebase link can point at the object metadata instead of the bytes.
  const isImageCandidate = (value: Blob | null): value is Blob =>
    !!value?.size && !/^(text\/)|json|xml/i.test(value.type);
  if (!isImageCandidate(blob)) {
    const file = storageReference(source);
    if (!file) return null;
    blob = await getBlob(file);
  }
  if (signal.aborted || !isImageCandidate(blob)) return null;
  const typed = blob.type.startsWith("image/") ? blob : new Blob([blob], { type: inferMimeTypeFromValue(source) });
  return convertBlobToJpegIfNeeded(typed);
}

type Phase = "resolving" | "loading" | "recovering" | "ready" | "failed";

// The parent keys this component by event and photo. A late callback from a
// previous slide cannot change the current slide or reset its loaded state.
export default function EventPhoto({ source, alt }: { source: string; alt: string }) {
  const [url, setUrl] = useState(() => directSource(source));
  const [phase, setPhase] = useState<Phase>(url ? "loading" : "resolving");
  const image = useRef<HTMLImageElement>(null);
  const objectUrl = useRef<string | null>(null);

  useEffect(() => () => {
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
  }, []);

  useLayoutEffect(() => {
    const node = image.current;
    if (phase === "loading" && node?.complete && node.naturalWidth > 0) setPhase("ready");
  }, [phase, url]);

  useEffect(() => {
    if (phase !== "resolving" && phase !== "recovering") return;
    const controller = new AbortController();
    const { signal } = controller;
    const timeout = window.setTimeout(() => {
      controller.abort();
      setPhase("failed");
    }, 12_000);

    async function load() {
      if (phase === "resolving") {
        const file = storageReference(source);
        if (!file) return setPhase("failed");
        const resolved = await getDownloadURL(file);
        if (signal.aborted) return;
        setUrl(resolved);
      } else {
        const blob = await recoverPhoto(source, url, signal);
        if (signal.aborted) return;
        if (!blob) return setPhase("failed");
        objectUrl.current = URL.createObjectURL(blob);
        setUrl(objectUrl.current);
      }
      setPhase("loading");
    }
    void load().catch(() => {
      if (!signal.aborted) setPhase(phase === "resolving" ? "recovering" : "failed");
    });
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [phase, source, url]);

  if (phase === "failed") {
    return (
      <span className="tailgate-details-carousel-image-fallback">
        Image unavailable.
        {url && !url.startsWith("blob:") && !url.startsWith("data:") && (
          <a href={url} target="_blank" rel="noopener noreferrer">Open image</a>
        )}
      </span>
    );
  }

  return (
    <>
      {phase !== "ready" && (
        <span className="tailgate-details-carousel-image-loading" aria-hidden="true">
          <span className="tailgate-details-carousel-image-spinner" />
        </span>
      )}
      {url && (phase === "loading" || phase === "ready") && (
        <img
          ref={image}
          className="tailgate-details-carousel-image"
          src={url}
          alt={alt}
          loading="eager"
          onLoad={() => setPhase("ready")}
          onError={() => setPhase(objectUrl.current ? "failed" : "recovering")}
        />
      )}
    </>
  );
}
