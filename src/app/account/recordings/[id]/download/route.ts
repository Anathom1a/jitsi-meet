import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { getRecording, recordingDownloadUrl } from "@/lib/recordings";
import { getCurrentUser } from "@/lib/session";

/** Скачивание записи: перенаправляет на подписанную ссылку хранилища (действует 15 минут). */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();

  if (!user) {
    return new Response(null, { status: 303, headers: { Location: "/login" } });
  }
  const { id } = await ctx.params;
  const recording = await getRecording(await getDb(), user.id, id);

  if (!recording) {
    return new Response("Запись не найдена", { status: 404 });
  }

  return new Response(null, {
    status: 303,
    headers: { Location: recordingDownloadUrl(getConfig(), recording), "Cache-Control": "no-store" },
  });
}
