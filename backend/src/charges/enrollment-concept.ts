/** Concepts whose name includes "matrícula" bill the enrollment fee. */
export function isEnrollmentConcept(name: string): boolean {
  return name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .includes('matricula');
}
