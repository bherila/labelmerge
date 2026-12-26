import { runnerImport } from 'vite'

// Keep secrets out of process arguments, interactive terminal echo and diagnostics.
if (process.stdin.isTTY || process.argv.length !== 2) {
  console.error('Pipe a dedicated Shippo test key into this command on standard input.')
  process.exitCode = 1
} else {
  try {
    let input = ''
    for await (const chunk of process.stdin) {
      input += chunk
      if (input.length > 256) throw new Error()
    }
    const { module: { probeShippo } } = await runnerImport('./worker/shippo.ts', {
      configFile: false, envFile: false, logLevel: 'silent',
    })
    const result = await probeShippo(input.trim())
    console.log(JSON.stringify(result))
    process.exitCode = result.status === 'verified' ? 0 : result.status === 'listed_only' ? 2 : 1
  } catch {
    console.error('Could not run the Shippo check.')
    process.exitCode = 1
  }
}
