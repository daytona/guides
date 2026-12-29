/*
 * Copyright 2025 Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Daytona } from '@daytona/sdk'
import { DISABLED, ImageBuilder } from '@daytona/sdk/v2'
import type { InterpreterResult, Sandbox } from '@daytona/sdk/v2'
import * as dotenv from 'dotenv'
import OpenAI from 'openai'
import * as fs from 'fs'

// Load environment variables from the .env file
dotenv.config()

const CODING_MODEL = 'gpt-5.1'
const SUMMARY_MODEL = 'gpt-4o'

// The sandbox image: Python with the packages the generated code uses. ipykernel lets
// Daytona's code interpreter run on this Python directly. The first run builds the image
// (under a minute); later runs reuse it.
const SANDBOX_IMAGE = ImageBuilder.debianSlim('3.12').pipInstall('ipykernel', 'pandas', 'numpy', 'matplotlib')

// Helper function to extract Python code from a given string
function extractPython(text: string): string {
  const m = text.match(/```python([\s\S]*?)```/)
  return m ? m[1].trim() : ''
}

// Helper function to describe a code run for the LLM: output, plus the error if the run failed
function describeRun(result: InterpreterResult): string {
  let output = result.logs.stdout
  // Text of displayed values (e.g. a bare expression on the last line); charts are saved separately
  for (const value of result.results) {
    if (value.text && !value.png) output += `\n${value.text}`
  }
  if (result.error) {
    output += `\n${result.error.name}: ${result.error.value}\n${result.error.traceback.join('\n')}`
  } else if (result.process.reason !== 'exited' || (result.process.exitCode ?? 0) !== 0) {
    output += `\nRun failed (${result.process.reason}, exit code ${result.process.exitCode}):\n`
    output += result.logs.stderr.slice(-2000)
  }
  return output.trim()
}

// Make sure you have the DAYTONA_API_KEY and OPENAI_API_KEY environment variables set
const dt = new Daytona()
const openai = new OpenAI()

async function run() {
  let sb: Sandbox | null = null

  try {
    // Create a sandbox from the Python image
    sb = await dt.v2.createFromBuild(SANDBOX_IMAGE, {
      // Delete the sandbox after one hour, even if the cleanup below never runs
      // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
      lifecyclePolicy: { timeoutSeconds: 60 * 60, onTimeout: 'delete', idleExpirySeconds: DISABLED },
    })

    // Upload the CSV file to the home directory of the sandbox user (root: /root)
    const csvPath = 'cafe_sales_data.csv'
    const home = (await sb.exec('printf %s "$HOME"')).stdout
    const sandboxCsvPath = `${home}/${csvPath}`
    await sb.fs.uploadFile(csvPath, sandboxCsvPath)

    // Define the user prompt
    const userPrompt = `Give the three highest revenue products for the month of January and show them as a bar chart.`
    console.log('Prompt:', userPrompt)

    // Generate the system prompt with the first few rows of data for context
    const csvSample = fs.readFileSync(csvPath, 'utf8').split('\n').slice(0, 3).join('\n')
    const systemPrompt = `
You are a helpful assistant that analyzes data.
To run Python code in a sandbox, output a single block of code.
The sandbox:
 - has pandas, numpy and matplotlib installed.
 - contains ${sandboxCsvPath}.
Plot any charts that you create and show them with plt.show().
The first few rows of ${sandboxCsvPath} are:
${csvSample}
After seeing the results of the code, answer the user's query.`

    // Generate the Python code with the LLM
    console.log('Generating code...')
    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ]
    const llmOutput = await openai.chat.completions.create({
      model: CODING_MODEL,
      messages: messages,
    })
    messages.push(llmOutput.choices[0].message)

    // Extract and execute Python code from the LLM's response
    console.log('Running code...')
    const code = extractPython(llmOutput.choices[0].message.content || '')
    const result = await sb.runCode(code, { timeoutSeconds: 180 })
    messages.push({ role: 'user', content: `Code execution result:\n${describeRun(result)}.` })

    // Save the charts the code displayed as PNG files
    const charts = result.results.flatMap((output) => (output.png ? [output.png] : []))
    charts.forEach((png, index) => {
      const filename = `chart-${index}.png`
      fs.writeFileSync(filename, png, { encoding: 'base64' })
      console.log(`✓ Chart saved to ${filename}`)
    })

    // Generate the final response with the LLM
    const summaryOutput = await openai.chat.completions.create({
      model: SUMMARY_MODEL,
      messages: messages,
    })
    console.log('Response:', summaryOutput.choices[0].message.content)
  } catch (error) {
    console.error('Error executing example:', error)
  } finally {
    if (sb) {
      try {
        await sb.delete()
      } catch (error) {
        // Keep the original error; the lifecycle policy deletes the sandbox later anyway
        console.error(`Failed to delete the sandbox ${sb.id}:`, error)
      }
    }
  }
}

run()
