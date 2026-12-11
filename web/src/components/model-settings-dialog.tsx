import { useLocale } from "@/lib/i18n"
import { useState } from "react"
import { Cpu } from "lucide-react"
import { DefaultsSettings } from "@/components/defaults-settings"
import { PiProfileSettings } from "@/components/pi-profile-settings"
import { ProjectMemorySettings } from "@/components/project-memory-settings"
import { AgentsSettings } from "@/components/agents-settings"
import { TasksSettings } from "@/components/tasks-settings"
import { FederationSettings } from "@/components/federation-settings"
import { Bot, Globe, Inbox } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Section } from "@/components/ui/section"

/** Model settings as accordions: defaults with the providers they pick from, then project memory's parts. */
export function ModelSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t: tr } = useLocale()
  // A newly connected provider brings new models; remount the defaults so they list them.
  const [providers, setProviders] = useState(0)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] grid-cols-[minmax(0,1fr)] overflow-x-hidden overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Cpu className="size-5" /> {tr("ui.model-settings-d96087")}</DialogTitle>
          <DialogDescription className="sr-only">{tr("ui.session-defaults-providers-and-proj-a1a6f3")}</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
          <Section title={tr("ui.defaults-providers-3677ed")} hint={tr("ui.runtime-model-and-reasoning-for-new-a42dd2")} icon={<Cpu />} defaultOpen>
            <DefaultsSettings key={providers} onClose={() => onOpenChange(false)} />
            <div className="border-t pt-3">
              <PiProfileSettings onConnected={() => setProviders((n) => n + 1)} />
            </div>
          </Section>
          <Section title={tr("ui.agents-title")} hint={tr("ui.agents-hint")} icon={<Bot />} defaultOpen>
            <AgentsSettings />
          </Section>
          <Section title={tr("ui.tasks-title")} hint={tr("ui.tasks-hint")} icon={<Inbox />}>
            <TasksSettings />
          </Section>
          <Section title={tr("ui.federation-title")} hint={tr("ui.federation-hint")} icon={<Globe />}>
            <FederationSettings />
          </Section>
          <ProjectMemorySettings />
        </div>
      </DialogContent>
    </Dialog>
  )
}
