import { agentName, isApp, recipientName, type Recipient } from "./roomTeam";
import type { Room } from "./Rooms";

type Route = { to: Recipient; hint?: string; error?: string };

// Restrict lookup to this composer's eligible chats. Never expand a private
// draft into a public one or reinterpret an unavailable @name as Everyone.
export function mention(room: Room, options: Recipient[], current: Recipient, text: string): Route {
  const tags = Array.from(text.matchAll(/(?:^|[^\p{L}\p{N}_.+%-])@([\p{L}\p{N}_-]*)/gu));
  if (!tags.length) return {to:current};
  const agents = options.filter(id => id !== "both");
  if (tags.length > 1) return {to:current,error:"Mention just one agent."};
  const tag = tags[0];
  const handle = tag[1].toLowerCase();
  if (!handle) return {to:current,error:agents.map(id=>"@"+id).join(" · ") || "No connected chats."};
  const rest = text.slice(tag.index! + tag[0].indexOf("@") + 1).toLowerCase();
  // A numbered sibling that has gone away must not address the first seat.
  const numbered = /^(codex|claude|devin) +(\d+)\b/.exec(rest);
  if (numbered && !agents.some(id => id === numbered[1]+"-"+numbered[2]))
    return {to:current,error:"That chat is unavailable."};
  const hits = agents.flatMap(id => {
    const alias = room.aliases?.[id]?.trim().toLowerCase();
    const display = recipientName(id).toLowerCase();
    const keys = [id,display,display.replaceAll(" ",""),display.replaceAll(" ","-")];
    if (alias) keys.push(alias,alias.replaceAll(" ","-"));
    return keys.filter(key => rest.startsWith(key) && !/^[\p{L}\p{N}_-]/u.test(rest.slice(key.length)))
      .map(key => ({id,length:key.length}));
  });
  const longest = Math.max(...hits.map(h=>h.length));
  const matches = new Set(hits.filter(h=>h.length===longest).map(h=>h.id));
  if (matches.size !== 1) return {to:current,error:matches.size ? "Ambiguous name. Choose an agent." : "No matching chat. Type @ for names."};
  const [to] = matches;
  if (current !== "both" && current !== to) return {to:current,error:"Mention and chat recipient differ."};
  if (!text.slice(0,tag.index).trim() && !rest.slice(longest).replace(/^[\s,:.!?]+/,""))
    return {to:current,error:"Add a message for "+agentName(room,to)+"."};
  return {to,hint:isApp(to) ? "Shared · Only "+agentName(room,to)+" replies" : "Private to "+agentName(room,to)};
}
