import { getBrandingImage, isImageKind } from "@/lib/branding";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";

/**
 * Логотип, фон или виртуальный фон брендинга. В адресе ?v=<время изменения>, поэтому кеш долгий.
 * Виртуальный фон Jitsi рисует на canvas (crossOrigin="anonymous"), поэтому нужен CORS.
 */
export async function GET(_request: Request, ctx: { params: Promise<{ publicId: string; kind: string }> }) {
  const { publicId, kind } = await ctx.params;

  if (!isImageKind(kind)) {
    return new Response("Not found", { status: 404 });
  }
  const image = await getBrandingImage(await getDb(), publicId, kind);

  if (!image) {
    return new Response("Not found", { status: 404 });
  }

  return new Response(Buffer.from(image.bytes), {
    headers: {
      "Content-Type": image.type,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      // SVG загружает клиент: при открытии напрямую скрипты в нём не выполнятся.
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Access-Control-Allow-Origin": new URL(getConfig().meetUrl).origin,
      Vary: "Origin",
    },
  });
}
