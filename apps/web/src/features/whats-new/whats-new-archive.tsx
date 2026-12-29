import { ChevronRight } from "lucide-react";
import { useState } from "react";

import { Dialog } from "@/components/ui/dialog";
import { formatIsoDate } from "@/lib/format";

import { releaseNotes } from "./release-notes";
import { useWhatsNewReleases } from "./store";
import type { WhatsNewRelease } from "./types";
import { WhatsNewDialog } from "./whats-new-dialog";

interface WhatsNewArchiveProps {
  open: boolean;
  onClose: () => void;
  releases?: WhatsNewRelease[];
}

/**
 * Liste aller Versionen, auch der vergangenen. Ein Tipp öffnet das Karussell der Version, nach dem
 * Schließen ist man wieder in der Liste. Ändert nichts daran, was als „gesehen“ gilt.
 */
export function WhatsNewArchive({ open, onClose, releases = releaseNotes }: WhatsNewArchiveProps) {
  const { releases: visible } = useWhatsNewReleases(releases);
  const [selected, setSelected] = useState<WhatsNewRelease | null>(null);

  return (
    <>
      <Dialog
        open={open && !selected}
        onOpenChange={(next) => !next && onClose()}
        title="Was ist neu"
        description="Alle Neuerungen nach Version. Tipp eine an, um sie dir anzusehen."
      >
        <ul className="flex flex-col gap-2">
          {visible.map((release) => (
            <li key={release.id}>
              <button
                type="button"
                onClick={() => setSelected(release)}
                className="bg-inset hover:bg-border flex w-full items-center gap-3 rounded-card p-3.5 text-left"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="text-sm font-semibold">Version {release.version}</span>
                    <span className="text-muted text-xs">{formatIsoDate(release.date)}</span>
                  </span>
                  <span className="text-muted text-xs leading-relaxed">
                    {release.items.map((item) => item.title).join(" · ")}
                  </span>
                </span>
                <ChevronRight aria-hidden="true" className="text-muted size-4 shrink-0" />
              </button>
            </li>
          ))}
        </ul>
      </Dialog>
      {selected && (
        <WhatsNewDialog release={selected} open={open} archive onClose={() => setSelected(null)} />
      )}
    </>
  );
}
