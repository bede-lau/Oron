import { BookOpen, FilePenLine, Globe2, Mail, Search, ShoppingBag, Sun, Network, type LucideIcon } from "lucide-react";

export type OronSkill = { id: string; title: string; detail: string; icon: LucideIcon; prompt?: string; page?: "brief" | "drafts" | "memory"; requiresSources?: boolean; requiresGmail?: boolean };
export const ORON_SKILLS: OronSkill[] = [
  { id: "knowledge", title: "Ask my sources", detail: "Find answers with exact references.", icon: BookOpen, prompt: "Help me find an answer in my connected sources. Ask what I want to know.", requiresSources: true },
  { id: "research", title: "Research the web", detail: "Find current information and compare evidence.", icon: Globe2, prompt: "Research a topic on the public web with current, exact sources. Ask which topic I want to explore." },
  { id: "gmail", title: "Search Gmail", detail: "Look beyond imported messages when needed.", icon: Mail, prompt: "Help me find an email in my full Gmail history. Ask what I remember about it.", requiresGmail: true },
  { id: "shopping", title: "Scout products", detail: "Compare options before I decide.", icon: ShoppingBag, prompt: "Help me scout products. Ask about the item, budget and preferences, then compare current merchant sources. Scouting only." },
  { id: "reply", title: "Draft a reply", detail: "Find the words, ready for my review.", icon: FilePenLine, prompt: "Help me draft a reply. Ask who it is for and what I want to say." },
  { id: "brief", title: "Morning brief", detail: "Pull useful priorities into one view.", icon: Sun, page: "brief" },
  { id: "form", title: "Prepare a form", detail: "Draft answers that I can edit and approve.", icon: Search, page: "drafts" },
  { id: "wiki", title: "Connect my knowledge", detail: "Review linked notes and saved memory.", icon: Network, page: "memory", requiresSources: true },
];
