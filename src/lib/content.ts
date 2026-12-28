import type { Lernhilfe, Stufe } from '@pruefung/core';

const BASIS = `${import.meta.env.BASE_URL}content`;

export async function lernhilfeLaden(stufe: Stufe): Promise<Lernhilfe> {
  const datei = stufe === 'B1' ? 'lernhilfe' : `lernhilfe-${stufe.toLowerCase()}`;
  const res = await fetch(`${BASIS}/${datei}.json`, { cache: 'default' });
  if (!res.ok) {
    throw new Error(`${datei}.json konnte nicht geladen werden (HTTP ${res.status}).`);
  }
  return (await res.json()) as Lernhilfe;
}
