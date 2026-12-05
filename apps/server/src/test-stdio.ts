import { main } from './start.ts'
import { testRegistry, testRuntime } from './test-tools.ts'

await main('stdio', {
  registry: testRegistry,
  createRuntime: options => {
    const runtime = testRuntime(options)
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
