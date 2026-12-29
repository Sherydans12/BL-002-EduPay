import { compareCourseNames } from './course-order';

describe('compareCourseNames', () => {
  it('orders school levels regardless of spacing, accents and case', () => {
    const expected = [
      'Pre-Kínder',
      'Kínder A',
      '1°Basico',
      '2° BÁSICO',
      '3° Básico A',
      '3° Básico B',
      '8º básico',
      '1°Medio',
      '4° MEDIO',
      'CURSO DE PRUEBA',
    ];
    expect([...expected].reverse().sort(compareCourseNames)).toEqual(expected);
  });
});
