import { sqlResource } from './sql-resource';

describe('sqlResource', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs that it was called', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    sqlResource();

    expect(log).toHaveBeenCalledWith('[ngx-duckkit] sqlResource() called');
  });
});
