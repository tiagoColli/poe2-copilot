import { main } from './start.ts'
import { testChatRegistry, testRegistry, testRuntime } from './test-tools.ts'

function origin(name: string): string {
  const prefix = `--${name}=`
  const found = process.argv.find(arg => arg.startsWith(prefix))
  if (found === undefined) throw new Error(`test-stdio needs ${prefix}<origin>`)
  return found.slice(prefix.length)
}

await main('stdio', {
  registry: process.argv.includes('--chat-tool')
    ? testChatRegistry
    : testRegistry,
  createRuntime: options => {
    const runtime = testRuntime(options, {
      demo: origin('demo'),
      demo2: origin('demo2'),
    })
    return {
      ...runtime,
      close: async () => {
        process.stderr.write('runtime closed\n')
        await runtime.close()
        if (process.argv.includes('--close-fails')) {
          throw new Error('close failed on request')
        }
      },
    }
  },
})
