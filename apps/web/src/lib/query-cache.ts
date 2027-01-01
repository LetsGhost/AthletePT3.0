/**
 * `gcTime` für die Abfragen hinter den Tabs. Nach den üblichen 5 Minuten wäre der Cache leer, und
 * nach einer Pause stünden beim Tab-Wechsel wieder Platzhalter. So erscheint der letzte Stand
 * sofort und wird im Hintergrund aktualisiert.
 *
 * Nicht für Daten verwenden, aus denen ein Formular startet (Training, Plan- und
 * Vorlagen-Editor): Ein Tage alter Stand führt dort zu Konflikten bei `revision`.
 */
export const TAB_CACHE_MS = 24 * 60 * 60 * 1000;
