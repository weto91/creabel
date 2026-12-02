// Apartados de Ajustes: [clave, icono]. Los comparten el menú lateral y la página de ajustes.
import { isApp, isSecondaryWindow } from './platform.js';

const ALL_SECTIONS = [
  ['language', 'globe'],
  ['appearance', 'palette'],
  ['mobilebar', 'menu'],
  ['editor', 'edit'],
  ['data', 'trash'],
  ['backup', 'download'],
  ['sync', 'sync'],
  ['about', 'info'],
];

// La sincronización solo existe en la aplicación. Ella y las copias se manejan desde la ventana
// principal: las que se abren con «Abrir en una ventana nueva» no las tienen.
const here = { sync: isApp && !isSecondaryWindow, backup: !isSecondaryWindow };
export const SETTINGS_SECTIONS = ALL_SECTIONS.filter(([key]) => here[key] !== false);

export const settingsSection = (key) => (SETTINGS_SECTIONS.some(([k]) => k === key) ? key : SETTINGS_SECTIONS[0][0]);
