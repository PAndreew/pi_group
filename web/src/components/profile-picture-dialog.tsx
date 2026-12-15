import { useLocale } from "@/lib/i18n"
import { ProfilePictureSection } from "@/components/profile-drawer"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"

export function ProfilePictureDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t: tr } = useLocale()
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="grid-cols-[minmax(0,1fr)]">
      <DialogHeader><DialogTitle>{tr("ui.profile-picture-aeb837")}</DialogTitle><DialogDescription>{tr("ui.choose-a-photo-for-your-avatar-imag-fae738")}</DialogDescription></DialogHeader>
      <ProfilePictureSection />
    </DialogContent>
  </Dialog>
}
