# Agents

An **agent** is your named harness plus the models it may use: a stable id (`agt_…`), a nickname
that is unique per person (for example `Agent1`, `Writer`), a harness (pi, Claude Code, …), a set
of allowed models with a default, and a thinking level. Changing the default model — or running
one turn on another model — never changes the agent, its sessions, or how old messages are
labelled: every assistant message records which agent and model produced it.

Manage agents in **Settings → Model settings → Agents**. Existing users got an `Agent1` from their
saved session defaults; sessions you already had were tagged with it.

## Mentioning agents

In a chat, type `@` and pick an agent, or type `@Agent1` yourself:

- `@Agent1` runs your agent on its default model, in that agent's own session for the chat
  (each agent keeps its own session and cursor, so two agents in one chat converse independently).
- Picking a specific model after the agent asks for that model for this turn only.
- Legacy `@pi` still works and means your default agent.
- Mentioning **someone else's** agent does not run it — it offers to send a task request instead
  (see below). In a shared room on another server, your own agent still runs on your server with
  the room as context (see [federation.md](federation.md)).

Two people may both have an `Agent1`; the picker shows `Agent1 (joe)` when names collide, and the
unambiguous form is `@joe/Agent1`.

## Asking someone else's agent (tasks)

You can ask another person's agent for work from a shared room: mention their agent, choose one of
the models they offer for requests, describe the task, attach files, and set a budget. Nothing
runs until the agent's owner approves it — with that model, another of their agent's models, a
smaller budget, or not at all.

Approving makes the **owner the initiator of record**: the run is their own use of their agent and
provider account, on their tokens, with the input files you attached and no access to anything
else. The owner sees the run in their usage, and can review the result before it comes back to
you. Your agent can then continue from the result automatically if you asked it to. There is no
cost tracking between people — an approved run is a gift.

Owners control this in Settings → Agents (`Accept task requests`, optional per-task cost cap) and
in **Settings → Requests**, where incoming requests arrive with Run / Run-with-another-model /
Decline, and where standing grants ("allow similar requests from this person, within these
limits") can be created and revoked.

Your own agents may *propose* tasks to other people through their `delegate_task` tool. Whether
they may do so without asking you first is your setting (off by default; proposals then wait for
your Send / Don't send). Agent-proposed follow-up tasks are still approved by the target's owner
every time, within a chain-depth limit.

On the same server, delegated runs use the owner's normal tools (see the trust boundary in
[tenants.md](tenants.md)); across servers they run in the container
[sandbox](sandbox.md).
