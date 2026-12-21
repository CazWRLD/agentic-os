import { getOrCreateToken } from "@/lib/auth";
import { EditorApp } from "@/components/editor/editor-app";

export const dynamic = "force-dynamic";

export default function EditorPage() {
  return <EditorApp token={getOrCreateToken()} />;
}
