import { ChatApp } from "@/components/chat/chat-app";
import { getOrCreateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { profileSkills } from "@/lib/hermes-profile";

export const dynamic = "force-dynamic";

export default function ChatPage() {
  const skills = profileSkills().map(({ name, suite, description }) => ({ name, suite, description: description.slice(0, 200) }));
  return <ChatApp token={getOrCreateToken()} agent={getConfig().agent_name || "your assistant"} skills={skills} />;
}
