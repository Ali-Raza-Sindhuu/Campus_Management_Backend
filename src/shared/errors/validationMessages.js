import { z } from 'zod';

const count = (n, word) => `${n} ${word}${Number(n) === 1 ? '' : 's'}`;
const isEmpty = (input) => input === undefined || input === null || input === '';
const FORMATS = { email: 'Enter an email such as name@example.com', url: 'Enter a full link that starts with https://', date: 'Enter a date', datetime: 'Enter a date and time', time: 'Enter a time' };
const TYPES = { number: 'Enter a number', int: 'Enter a whole number', date: 'Enter a date', boolean: 'Choose yes or no', array: 'Choose at least one' };

/**
 * The words a person reads under a field when a schema gives no message of its own — docs/03 (error codes, 422).
 * A message written in the schema always wins over these.
 */
export function plainMessage(issue) {
  const { code, origin, input } = issue;
  if (code === 'invalid_type') return isEmpty(input) ? 'This is required' : TYPES[issue.expected] ?? 'This value is not valid';
  if (code === 'too_small') {
    const min = String(issue.minimum);
    if (origin === 'string') return Number(min) <= 1 ? 'This is required' : `Write at least ${count(min, 'character')}`;
    if (origin === 'array' || origin === 'set') return `Choose at least ${min}`;
    if (origin === 'date') return 'This date is too early';
    return issue.inclusive === false ? `Must be more than ${min}` : `Must be ${min} or more`;
  }
  if (code === 'too_big') {
    const max = String(issue.maximum);
    if (origin === 'string') return `Use ${count(max, 'character')} or fewer`;
    if (origin === 'array' || origin === 'set') return `Choose ${max} or fewer`;
    if (origin === 'date') return 'This date is too late';
    return issue.inclusive === false ? `Must be less than ${max}` : `Must be ${max} or less`;
  }
  if (code === 'invalid_format') return isEmpty(input) ? 'This is required' : FORMATS[issue.format] ?? 'This is not in the right form';
  if (code === 'invalid_value') return isEmpty(input) ? 'Choose one' : 'Choose one from the list';
  if (code === 'not_multiple_of') return Number(issue.divisor) === 1 ? 'Enter a whole number' : `Use steps of ${issue.divisor}`;
  if (code === 'unrecognized_keys') return `Not accepted here: ${issue.keys.join(', ')}`;
  return undefined;
}

z.config({ customError: plainMessage });
