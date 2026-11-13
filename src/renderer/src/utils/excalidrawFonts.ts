import { FONT_FAMILY, hashString } from '@excalidraw/excalidraw';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { customBoardFontFamily } from '../../../shared/customFonts';

const CUSTOM_FONT_KEY = 'revezoneFontFamily';
const customFamilies = new Map<string, number>();
const namesById = new Map<number, string>();

export function registerCustomFontFamily(name: string) {
  const existing = customFamilies.get(name);
  if (existing !== undefined) return existing;

  // Native .excalidraw export writes the live numeric ID. Registering the same
  // installed font on another launch must produce the same ID.
  let id = 10_000 + (hashString(name) >>> 0);
  while (namesById.has(id)) id += 1;
  customFamilies.set(name, id);
  namesById.set(id, name);
  // Excalidraw uses this map to resolve the CSS family in the canvas and text editor.
  (FONT_FAMILY as Record<string, number>)[JSON.stringify(customBoardFontFamily(name))] = id;
  return id;
}

function registerInstalledFonts() {
  const registered = window.electron?.process.env.registeredFonts;
  if (!registered) return;
  try {
    const fonts: { name?: string }[] = JSON.parse(registered);
    fonts
      .map(({ name }) => name)
      .filter((name): name is string => typeof name === 'string' && name.length > 0)
      .sort()
      .forEach(registerCustomFontFamily);
  } catch (error) {
    console.error('Could not register installed whiteboard fonts', error);
  }
}

registerInstalledFonts();

export function getCustomFontFamilyName(id: unknown) {
  if (typeof id === 'number') return namesById.get(id);
  // Older Revezone builds stored the file's family name followed by a numeric suffix.
  return typeof id === 'string' ? id.match(/^(.+)_\d+$/)?.[1] : undefined;
}

export function restoreCustomFontElements<T extends ExcalidrawElement>(
  elements: readonly T[]
): T[] {
  return elements.map((element) => {
    if (element.type !== 'text') return element;
    const savedName = element.customData?.[CUSTOM_FONT_KEY];
    const name =
      (typeof savedName === 'string' && savedName) || getCustomFontFamilyName(element.fontFamily);
    return name ? { ...element, fontFamily: registerCustomFontFamily(name) } : element;
  });
}

export function rememberCustomFontElements<T extends ExcalidrawElement>(
  elements: readonly T[]
): T[] {
  return elements.map((element) => {
    if (element.type !== 'text') return element;
    const name = getCustomFontFamilyName(element.fontFamily);
    if (name === element.customData?.[CUSTOM_FONT_KEY]) return element;
    const customData = { ...element.customData };
    if (name) customData[CUSTOM_FONT_KEY] = name;
    else delete customData[CUSTOM_FONT_KEY];
    return { ...element, customData };
  });
}
