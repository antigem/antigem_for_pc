// A chat of tool cards that use every field the app's cards draw (?mock&cards): pictures, a file read with line
// numbers, a hunk-less diff, a new file, a long command, a long and a failed output, a permission line.
import type { ChatMessage, ToolCall } from '@shared/model';

const PICS = [
    { id: 'img0', name: 'home.png', path: '/home/dev/projects/nebula-weather/shots/home.png', isImage: true, isAudio: false, size: 900, mimeType: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAABAUlEQVR4nO3RAQkAIBDAwM9mNxsbwBQijIMLMNisfQib7wU8ZXCcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEXlxUt1WfnpRAAAAAASUVORK5CYII=' },
    { id: 'img1', name: 'forecast.png', path: '/home/dev/projects/nebula-weather/shots/forecast.png', isImage: true, isAudio: false, size: 900, mimeType: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAABAklEQVR4nO3RAQkAIBDAwG9lAfsXsIwpRBgHF2CwOXsRNt8LeMrgOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjDI4zOM7gOIPjLo4vg95MYzR0AAAAAElFTkSuQmCC' },
    { id: 'img2', name: 'hourly.png', path: '/home/dev/projects/nebula-weather/shots/hourly.png', isImage: true, isAudio: false, size: 900, mimeType: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAABPElEQVR4nO3OAQkAMAzAsPnXc2kTcBWlMAoRkNk3OcwfBOUPgvIHQfmDoPxBUP4gKH8QlD8Iyh8E5Q+C8gdB+YOg/EFQ/iAofxCUPwjKHwTlD4LyB0H5g6D8QVD+ICh/EJQ/CMofBOUPgvIHQfmDoPxBUP4gKH8QlD8Iyh8E5Q+C8gdB+YOg/EFQ/iAofxCUPwjKHwTlD4LyB0H5g6D8QVD+ICh/EJQ/CMofBOUPgvIHQfmDoPxBUP4gKH8QlD8Iyh8E5Q+C8gdB+YOg/EFQ/iAofxCUPwjKHwTlD4LyB0H5g6D8QVD+ICh/EJQ/CMofBOUPgvIHQfmDoPxBUP4gKH8QlD8Iyh8E5Q+C8gdB+YOg/EFQ/iAofxCUPwjKHwTlD4LyB0H5g6D8QVD+ICh/EJQ/CMofBOUPgvIHQX0K74oKsAMpcgAAAABJRU5ErkJggg==' },
    { id: 'img3', name: 'settings.png', path: '/home/dev/projects/nebula-weather/shots/settings.png', isImage: true, isAudio: false, size: 900, mimeType: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAABAUlEQVR4nO3RAQkAIBDAwG9gPcvZ1RQijIMLMNisswmb7wU8ZXCcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEXurV9su4q5lMAAAAASUVORK5CYII=' },
    { id: 'img4', name: 'dark-mode.png', path: '/home/dev/projects/nebula-weather/shots/dark-mode.png', isImage: true, isAudio: false, size: 900, mimeType: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAABAUlEQVR4nO3RAQkAIBDAwG9nWCsYzhQijIMLMNjsdQib7wU8ZXCcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEGxxkcZ3CcwXEX3VoBKCepS2gAAAAASUVORK5CYII=' },
];

const t = (c: Partial<ToolCall> & { id: string; command: string }): ToolCall => ({ name: 'bash', toolType: 'BASH', status: 'SUCCESS', output: '', exitCode: null, durationMs: 1200, ...c });

export function cardsChat(conversationId: string): ChatMessage[] {
  const calls: ToolCall[] = [
    t({ id: 'c1', name: 'Read', toolType: 'VIEW_FILE', command: 'app.js (lines 20-29)', filePath: '/home/dev/projects/nebula-weather/src/app.js', firstLine: 20, output: `import { render } from "./ui";

export function main() {
  const data = load();
  render(data);
}

function load() {
  return fetch("/api/weather").then((r) => r.json());
}`, permission: 'Allowed · settings rule Read(src/**)' }),
    t({ id: 'c2', name: 'Read', toolType: 'VIEW_FILE', command: 'home.png', filePath: '/home/dev/projects/nebula-weather/shots/home.png', output: '[image]', images: [PICS[0]] }),
    t({ id: 'c3', name: 'mcp__browser__screenshots', toolType: 'MCP', command: 'browser / screenshots', output: 'Took 5 screenshots', images: PICS }),
    t({ id: 'c4', name: 'Edit', toolType: 'EDIT_FILE', command: 'app.js', filePath: '/home/dev/projects/nebula-weather/src/app.js', output: ' import { render } from "./ui";\n \n export function main() {\n-  const data = load();\n+  const data = await load();\n   render(data);\n }' }),
    t({ id: 'c5', name: 'Write', toolType: 'EDIT_FILE', command: 'notes.md', createdFile: true, filePath: '/home/dev/projects/nebula-weather/notes.md', output: '+# Notes\n+\n+- hourly chart on canvas\n+- reduced motion' }),
    t({ id: 'c6', name: 'Bash', command: "cat > build.sh <<'EOF'\nset -e\nnpm ci\nnpm run build\nnpm test\nEOF\nbash build.sh", exitCode: 0, output: `line 1 of the build log
line 2 of the build log
line 3 of the build log
line 4 of the build log
line 5 of the build log
line 6 of the build log
line 7 of the build log
line 8 of the build log
line 9 of the build log
line 10 of the build log
line 11 of the build log
line 12 of the build log
line 13 of the build log
line 14 of the build log
line 15 of the build log
line 16 of the build log
line 17 of the build log
line 18 of the build log
line 19 of the build log
line 20 of the build log
line 21 of the build log
line 22 of the build log
line 23 of the build log
line 24 of the build log
line 25 of the build log
line 26 of the build log
line 27 of the build log
line 28 of the build log
line 29 of the build log
line 30 of the build log
line 31 of the build log
line 32 of the build log
line 33 of the build log
line 34 of the build log
line 35 of the build log
line 36 of the build log
line 37 of the build log
line 38 of the build log
line 39 of the build log
line 40 of the build log
line 41 of the build log
line 42 of the build log
line 43 of the build log
line 44 of the build log
line 45 of the build log
line 46 of the build log
line 47 of the build log
line 48 of the build log
line 49 of the build log
line 50 of the build log
line 51 of the build log
line 52 of the build log
line 53 of the build log
line 54 of the build log
line 55 of the build log
line 56 of the build log
line 57 of the build log
line 58 of the build log
line 59 of the build log
line 60 of the build log` }),
    t({ id: 'c7', name: 'Bash', command: 'npm test', status: 'FAILED', exitCode: 1, output: 'test 1 ok\ntest 2 ok\ntest 3 ok\ntest 4 ok\ntest 5 ok\ntest 6 ok\ntest 7 ok\ntest 8 ok\ntest 9 ok\ntest 10 ok\ntest 11 ok\ntest 12 ok\ntest 13 ok\ntest 14 ok\ntest 15 ok\ntest 16 ok\ntest 17 ok\ntest 18 ok\ntest 19 ok\ntest 20 ok\ntest 21 ok\ntest 22 ok\ntest 23 ok\ntest 24 ok\ntest 25 ok\ntest 26 ok\ntest 27 ok\ntest 28 ok\ntest 29 ok\ntest 30 ok\ntest 31 ok\ntest 32 ok\ntest 33 ok\ntest 34 ok\ntest 35 ok\ntest 36 ok\ntest 37 ok\ntest 38 ok\ntest 39 ok\nFAIL src/app.test.js\n  Expected 3, got 2\nTests: 1 failed, 39 passed' }),
    t({ id: 'c8', name: 'Grep', toolType: 'GREP_SEARCH', command: 'fetch\\(', filePath: '/home/dev/projects/nebula-weather/src', output: 'src/app.js:28: return fetch("/api/weather")' }),
    t({ id: 'c9', name: 'review_pr', toolType: 'UNKNOWN', command: 'review_pr', output: 'Looks good' }),
  ];
  const now = Date.now();
  return [
    { id: 'u1', conversationId, role: 'USER', content: 'Show me every kind of tool card', toolCalls: [], isStreaming: false, attachments: [], createdAt: now - 60_000 },
    {
      id: 'a1',
      conversationId,
      role: 'ASSISTANT',
      content: calls.map((c) => `<!-- tool_call:${c.id} -->`).join('\n\n') + '\n\nDone.',
      toolCalls: calls,
      isStreaming: false,
      attachments: [],
      createdAt: now - 50_000,
      tokenUsage: {
        promptTokens: 1200,
        outputTokens: 860,
        cachedTokens: 31000,
        cacheCreationTokens: 900,
        totalTokens: 33960,
        durationMs: 41_000,
        isEstimated: false,
        costUsd: 0.0101352,
        model: 'claude-opus-5-5',
        reasoningTokens: 240,
        stopReason: 'end_turn',
        permissionMode: 'acceptEdits',
        requestIds: ['req_011A', 'req_011B', 'req_011C'],
        apiCalls: [
          { input: 400, output: 120, cacheRead: 10000, cacheWrite: 900, requestId: 'req_011A', cost: 0.0042 },
          { input: 500, output: 300, cacheRead: 10500, cacheWrite: 0, requestId: 'req_011B', cost: 0.0031 },
          { input: 300, output: 440, cacheRead: 10500, cacheWrite: 0, requestId: 'req_011C', cost: 0.0000031 },
        ],
      },
    },
  ];
}
