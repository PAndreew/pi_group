import { useEffect, useState } from "react"
import { api, type PublicAgent } from "@/lib/api"
import { remoteMachines } from "@/lib/remote-machines"

export interface Person {
  id: string
  username: string
}

export interface AgentMentionRef { agentId: string; nickname: string; ownerName?: string; mine: boolean }

let directory: Promise<Person[]> | undefined
export const people = () => (directory ??= api.directory().then((d) => d.users, () => { directory = undefined; return [] }))

let agentList: Promise<AgentMentionRef[]> | undefined
export const listAgents = () => (agentList ??= api.agents().then(({ mine, others }) => [
  ...mine.filter((a) => !a.archived).map((a): AgentMentionRef => ({ agentId: a.id, nickname: a.nickname, mine: true })),
  ...(others as PublicAgent[]).map((a) => ({ agentId: a.id, nickname: a.nickname, ownerName: a.ownerName, mine: false })),
], () => { agentList = undefined; return [] }))

/** Lower-cased names that @ and # mentions in a sent message can refer to. */
export type MentionNames = { people: Set<string>; agents: Set<string>; machines: Set<string> }

const NBSP = "\u00a0"
let names: Promise<MentionNames> | undefined
let namesAt = 0
function loadNames() {
  if (!names || Date.now() - namesAt > 60_000) {
    namesAt = Date.now()
    names = Promise.all([people(), listAgents(), remoteMachines()]).then(([users, agents, machines]) => ({
      people: new Set(users.map((u) => u.username.toLowerCase())),
      agents: new Set(["pi", "beezy", ...agents.map((a) => a.nickname.replaceAll(" ", NBSP).toLowerCase())]),
      machines: new Set(machines.map((m) => m.name.toLowerCase())),
    }))
  }
  return names
}

/** The people, agents and machines mentions in messages are matched against; fetched once for every bubble. */
export function useMentionNames(enabled = true) {
  const [value, setValue] = useState<MentionNames>()
  useEffect(() => {
    if (!enabled) return
    let alive = true
    void loadNames().then((v) => { if (alive) setValue(v) }, () => {})
    return () => { alive = false }
  }, [enabled])
  return value
}
