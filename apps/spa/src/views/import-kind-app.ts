/**
 * What the import kinds read from the SPA (`ImportKindApp` in `libs/ui/import-kinds.ts`). Both
 * import views call it first, so a product's kind adds its data here, read with hooks or stores,
 * and the views stay the same (`docs/imports.md`, "Add a kind").
 *
 * @module
 */
import { useLocation } from "wouter-preact"
import type { ImportKindApp } from "@ui/import-kinds.ts"
import { importsStore } from "../state/imports.ts"
import { notesStore } from "../state/notes.ts"
import { selectionStore } from "../state/selection.ts"
import { notesOn } from "../modules.ts"
import { useStatementImportData } from "./statement-import-data.ts"

/** The modules, data and steps the import kinds need, for the import views. */
export function useImportKindApp(): ImportKindApp {
  const [, navigate] = useLocation()
  // The open import's stored options give each statement row its fallback category.
  const statement = useStatementImportData(selectionStore.groupId.value, {
    saved: importsStore.current.value?.options,
    navigate,
  })
  return {
    notes: notesOn(),
    showDeletedNotes: () => notesStore.setShowDeleted(true),
    statement,
  }
}
