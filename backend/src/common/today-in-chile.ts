/** Civil date in Chile: the server may already be on the next UTC day. */
export function todayInChile(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santiago',
  }).format(new Date());
}
