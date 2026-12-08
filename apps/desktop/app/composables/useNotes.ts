import { invoke } from "@tauri-apps/api/core";

/** Bytes sealed on device and on the Worker's R2; only the reference lives in the note. */
export interface NoteImage {
  id: string;
  name: string;
  mime: string;
  size: number;
}

export interface Note {
  id?: string;
  name: string;
  body: string;
  images?: NoteImage[];
}

const notes = ref<Note[]>([]);
const list = vaultList(notes, "note");
// Own delete: also removes images no other note uses.
const remove = (id: string) => invoke("note_delete", { id }).then(list.refresh);

export const useNotes = () => ({ notes, ...list, remove });
