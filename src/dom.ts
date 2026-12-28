export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Verbindet eine Gruppe von Auswahlknöpfen mit einem Wert. */
export function bindRadio(name: string, value: string, onChange: (value: string) => void) {
  for (const r of document.querySelectorAll<HTMLInputElement>(`input[name=${name}]`)) {
    r.checked = r.value === value;
    r.onchange = () => onChange(r.value);
  }
}
