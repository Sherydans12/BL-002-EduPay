import { Injectable } from '@nestjs/common';

/**
 * Reloj inyectable. La morosidad canónica se evalúa contra la fecha civil de
 * Chile del instante que entrega este reloj; las pruebas lo sustituyen.
 */
@Injectable()
export class ExecutiveClock {
  now(): Date {
    return new Date();
  }
}
