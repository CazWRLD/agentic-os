import { ChatApp } from "@/components/chat/chat-app";
import { getOrCreateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export default function ChatPage() {
  return <ChatApp token={getOrCreateToken()} agent={getConfig().agent_name || "your assistant"} />;
}
