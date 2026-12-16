import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';

type Status = 'provided' | 'partial' | 'no' | 'unknown';
type Kind = 'housing' | 'travel';
const app = window as unknown as {
  toLegacyRemoteJob(job: object): { meta: Record<Kind, Status> };
};
const examples: [Kind, string | undefined, Status][] = [
  ['housing', 'Opłacone', 'provided'],
  ['housing', 'Darmowe + wyżywienie', 'provided'],
  ['housing', 'Darmowe — na miejscu', 'provided'],
  ['housing', 'Tak — w okresie ON', 'provided'],
  ['travel', 'Tak — każda rotacja', 'provided'],
  ['travel', 'Bezpłatne przeloty', 'provided'],
  ['travel', 'Darmowe loty, preferowany Gdańsk', 'provided'],
  ['travel', 'Opłacone przeloty', 'provided'],
  ['housing', 'Na koszt pracodawcy', 'provided'],
  ['travel', 'Na koszt pracodawcy', 'provided'],
  ['housing', '2400 NOK / 14 dni', 'unknown'],
  ['travel', 'Pierwszy wyjazd do 3500 NOK pokrywa Adecco', 'partial'],
  ['travel', 'Pierwsza podróż do 2500 NOK', 'partial'],
  ['travel', 'Oslo ↔ projekt', 'unknown'],
  ['travel', 'Okazjonalne wyjazdy', 'unknown'],
  ['travel', 'Przeloty + transfer', 'unknown'],
  ['housing', 'Nie podano', 'unknown'],
  ['travel', undefined, 'unknown'],
  ['housing', 'Nieopłacone', 'no'],
  ['travel', 'Nie opłacone', 'no'],
  ['housing', 'Niezapewnione', 'no'],
  ['travel', 'Nie są zapewnione', 'no'],
  ['travel', 'Transport nie jest opłacony', 'no'],
  ['travel', 'Na własny koszt', 'no'],
  ['housing', 'Na koszt pracownika', 'no'],
  ['travel', 'Flights not included', 'no'],
  ['housing', 'Accommodation not provided', 'no'],
  ['travel', 'Not even partially paid', 'no'],
  ['housing', 'Częściowo opłacone', 'partial'],
  ['travel', 'Transport nie w pełni opłacony', 'partial'],
  ['travel', 'Partially paid flights', 'partial'],
  ['housing', 'Accommodation covered 50%', 'partial'],
  ['travel', 'Pokrycie 0%', 'no'],
  ['travel', 'Free flights', 'provided'],
  ['housing', 'Accommodation is included', 'provided'],
  ['travel', 'Flights paid by the employer', 'provided'],
  ['housing', 'Ikke inkludert', 'no'],
  ['travel', 'Delvis dekket', 'partial'],
  ['housing', 'Ikke oppgitt', 'unknown'],
  ['travel', 'Na koszt pracodawcy?', 'unknown'],
  ['travel', 'Transport może być opłacony', 'unknown'],
  ['housing', 'Housing may be included', 'unknown'],
  ['travel', 'Flights covered 50–100%', 'unknown'],
  ['housing', 'Free parking with accommodation available', 'unknown'],
  ['travel', 'Darmowy parking', 'unknown'],
  ['housing', 'Na koszt pracodawcy za dopłatą', 'unknown'],
  ['housing', 'Na koszt pracodawcy lub pracownika', 'unknown'],
  ['travel', 'Flights included upon request', 'unknown'],
  ['travel', 'Tak, ale za dopłatą', 'unknown'],
  ['housing', 'Free flights', 'unknown'],
  ['travel', 'Housing is free', 'unknown'],
];

describe('remote housing and travel benefits', () => {
  beforeAll(() => {
    const html = readFileSync('index.html', 'utf8');
    document.documentElement.innerHTML = html;
    const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]).join('\n');
    window.eval(code);
  });

  it.each(examples)('maps %s / %s to %s in the job card', (kind, raw, expected) => {
    const card = app.toLegacyRemoteJob({ id: 'synthetic', status: 'active', [kind]: { raw } });
    expect(card.meta[kind]).toBe(expected);
    expect(card.meta[kind === 'housing' ? 'travel' : 'housing']).toBe('unknown');
  });
});
