import { useCallback, useEffect, useState } from 'react';
import type { NoteKind, UserPriceNote } from '../types/crypto';
import {
  deleteCloudNote,
  fetchCloudNotes,
  isCloudWorkerConfigured,
  saveCloudNote,
} from '../services/workerApi';

const STORAGE_KEY = 'kriptopulse_chart_notes_v1';

function readAllNotes(): UserPriceNote[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // Ignore storage error
  }
  return [];
}

function writeAllNotes(notes: UserPriceNote[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
  } catch {
    // Ignore storage error
  }
}

export function useChartNotes(symbol: string) {
  const upper = symbol.toUpperCase();
  const [notes, setNotes] = useState<UserPriceNote[]>(() =>
    readAllNotes().filter((n) => n.symbol === upper)
  );

  // Reload local notes when symbol changes & sync with D1
  useEffect(() => {
    setNotes(readAllNotes().filter((n) => n.symbol === upper));

    if (!isCloudWorkerConfigured()) return;
    const controller = new AbortController();
    fetchCloudNotes(upper, controller.signal)
      .then((cloudItems) => {
        if (!cloudItems) return;
        const others = readAllNotes().filter((n) => n.symbol !== upper);
        // Merge local + cloud by id (cloud authoritative if same id)
        const localForSym = readAllNotes().filter((n) => n.symbol === upper);
        const mergedMap = new Map<string, UserPriceNote>();
        for (const l of localForSym) mergedMap.set(l.id, l);
        for (const c of cloudItems) mergedMap.set(c.id, c);
        const mergedForSym = Array.from(mergedMap.values()).sort(
          (a, b) => b.createdAt - a.createdAt
        );
        writeAllNotes([...others, ...mergedForSym]);
        setNotes(mergedForSym);
      })
      .catch(() => undefined);

    return () => controller.abort();
  }, [upper]);

  const addNote = useCallback(
    (price: number, label: string, kind: NoteKind) => {
      const newNote: UserPriceNote = {
        id: `${upper}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        symbol: upper,
        price,
        label: label.trim() || 'Fiyat Notu',
        kind,
        createdAt: Math.floor(Date.now() / 1000),
      };

      setNotes((prev) => {
        const nextForSym = [newNote, ...prev];
        const others = readAllNotes().filter((n) => n.symbol !== upper);
        writeAllNotes([...others, ...nextForSym]);
        return nextForSym;
      });

      if (isCloudWorkerConfigured()) {
        saveCloudNote(newNote);
      }
    },
    [upper]
  );

  const removeNote = useCallback(
    (id: string) => {
      setNotes((prev) => {
        const nextForSym = prev.filter((n) => n.id !== id);
        const others = readAllNotes().filter((n) => n.symbol !== upper);
        writeAllNotes([...others, ...nextForSym]);
        return nextForSym;
      });

      if (isCloudWorkerConfigured()) {
        deleteCloudNote(id);
      }
    },
    [upper]
  );

  return { notes, addNote, removeNote };
}
