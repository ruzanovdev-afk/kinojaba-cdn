import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export interface RunOptions {
  /** Вызывается на каждую строку stdout. */
  onStdoutLine?: (line: string) => void;
  /** Вызывается на каждую строку stderr. */
  onStderrLine?: (line: string) => void;
  signal?: AbortSignal;
  cwd?: string;
}

export interface RunResult {
  stdout: string;
  stderrTail: string;
}

/** Запуск процесса без shell; ошибка содержит хвост stderr для диагностики. */
export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, signal: opts.signal, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    const tail: string[] = [];

    createInterface({ input: child.stdout }).on('line', (line) => {
      if (opts.onStdoutLine) opts.onStdoutLine(line);
      else stdout += `${line}\n`;
    });
    createInterface({ input: child.stderr }).on('line', (line) => {
      tail.push(line);
      if (tail.length > 40) tail.shift();
      opts.onStderrLine?.(line);
    });

    child.on('error', (err) => {
      const e = err as NodeJS.ErrnoException;
      reject(e.code === 'ENOENT' ? new Error(`Не найден исполняемый файл «${cmd}» — он установлен и есть в PATH?`) : err);
    });
    child.on('close', (code, signal) => {
      const stderrTail = tail.join('\n');
      if (code === 0) resolve({ stdout, stderrTail });
      else reject(new Error(`${cmd} завершился с кодом ${code ?? signal}:\n${stderrTail}`));
    });
  });
}
