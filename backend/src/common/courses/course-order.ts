const collator = new Intl.Collator('es-CL', {
  numeric: true,
  sensitivity: 'base',
});

/** Kínder, luego Básico, luego Medio; un nombre sin nivel queda al final. */
function courseRank(name: string): number {
  const text = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (/pre\s*-?\s*kinder/.test(text)) return 0;
  if (/kinder/.test(text)) return 1;
  const match = /(\d{1,2})\s*[°º]?\s*(basico|medio)/.exec(text);
  if (!match) return 1000;
  return (match[2] === 'basico' ? 100 : 200) + Number(match[1]);
}

/** Orden escolar: 1° a 8° Básico y después 1° a 4° Medio. */
export function compareCourseNames(a: string, b: string): number {
  return courseRank(a) - courseRank(b) || collator.compare(a, b);
}
