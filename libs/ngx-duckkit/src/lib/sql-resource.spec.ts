import { sqlResource } from './sql-resource';

describe('sqlResource', () => {
  it('is exported as a function', () => {
    expect(sqlResource).toBeTypeOf('function');
  });
});
