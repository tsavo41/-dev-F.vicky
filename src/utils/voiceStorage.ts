import type { StoredVoiceNote, VoiceNoteMetadata } from '../types/proposal';

const DB_NAME = 'festus_vicky_radio_db';
const DB_VERSION = 1;
const STORE_NAME = 'voice_notes';
const PRIMARY_KEY = 'festus_proposal_voice';

const BUNDLED_CANDIDATES = [
  { url: '/audio/proposal.mp3', mimeType: 'audio/mpeg', name: 'proposal.mp3' },
  { url: '/audio/proposal.wav', mimeType: 'audio/wav', name: 'proposal.wav' },
  { url: '/audio/proposal.webm', mimeType: 'audio/webm', name: 'proposal.webm' },
  { url: '/audio/proposal.m4a', mimeType: 'audio/mp4', name: 'proposal.m4a' },
  { url: '/audio/proposal.ogg', mimeType: 'audio/ogg', name: 'proposal.ogg' },
];

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      reject(new Error('IndexedDB is not supported in this browser.'));
      return;
    }
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open local audio storage.'));
  });
}

export async function saveVoiceNoteToDb(note: StoredVoiceNote): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(note, PRIMARY_KEY);
    req.onerror = () => reject(req.error ?? new Error('Could not save recording locally.'));
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Could not complete audio save.'));
    };
  });
}

export async function loadVoiceNoteFromDb(): Promise<StoredVoiceNote | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(PRIMARY_KEY);
      req.onsuccess = () => {
        const result = req.result as StoredVoiceNote | undefined;
        db.close();
        if (result && result.blob instanceof Blob && result.metadata) {
          resolve(result);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        reject(req.error ?? new Error('Could not read saved recording.'));
      };
    });
  } catch {
    return null;
  }
}

export async function clearVoiceNoteFromDb(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(PRIMARY_KEY);
      req.onerror = () => reject(req.error ?? new Error('Could not delete saved recording.'));
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('Could not complete audio deletion.'));
      };
    });
  } catch {
    // Gracefully ignore when storage is unavailable
  }
}

/**
 * Checks whether a bundled voice note file has been placed in /public/audio/
 * so published builds automatically play Festus's voice on every visitor's device.
 */
export async function detectBundledVoiceNote(): Promise<VoiceNoteMetadata | null> {
  for (const candidate of BUNDLED_CANDIDATES) {
    try {
      const res = await fetch(candidate.url, { method: 'HEAD' });
      const contentType = res.headers.get('content-type')?.toLowerCase() ?? '';
      // Avoid Vite SPA fallback returning index.html with 200 OK
      if (res.ok && !contentType.includes('text/html')) {
        const sizeHeader = res.headers.get('content-length');
        const sizeBytes = sizeHeader ? parseInt(sizeHeader, 10) || 0 : 0;
        return {
          id: `bundled-${candidate.name}`,
          name: candidate.name,
          mimeType: contentType.startsWith('audio/') ? contentType : candidate.mimeType,
          sizeBytes,
          durationSec: 0,
          sourceKind: 'bundled',
          savedAt: new Date().toISOString(),
          url: candidate.url,
        };
      }
    } catch {
      // Try next format
    }
  }
  return null;
}
