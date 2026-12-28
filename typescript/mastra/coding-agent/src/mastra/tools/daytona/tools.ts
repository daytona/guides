/*
 * Copyright 2025 Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import { createTool } from '@mastra/core/tools'
import z from 'zod'
import {
  errorMessage,
  getDaytonaClient,
  getSandboxById,
  getSandboxHome,
  normalizeSandboxPath,
  SANDBOX_IMAGE,
} from './utils'
import { DaytonaNotFoundError } from '@daytona/sdk'
import { DISABLED } from '@daytona/sdk/v2'

export const createSandbox = createTool({
  id: 'createSandbox',
  description: 'Create a sandbox',
  inputSchema: z.object({
    name: z
      .string()
      .regex(
        /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/,
        'Use 1-128 letters, digits, ".", "_" or "-", not starting with "."',
      )
      .optional()
      .describe(
        'Custom sandbox name: 1-128 letters, digits, ".", "_" or "-", not starting with ".". Creating a sandbox with the name of one that still exists returns that sandbox if the other options match, and fails otherwise.',
      ),
    labels: z.record(z.string()).optional().describe('Custom sandbox labels'),
    envVars: z.record(z.string()).optional().describe(`
      Custom environment variables for the sandbox.
      Used when executing commands and code in the sandbox.
      Can be overridden with the \`envs\` argument when executing commands or code.
    `),
  }),
  outputSchema: z
    .object({
      sandboxId: z.string(),
    })
    .or(
      z.object({
        error: z.string(),
      }),
    ),
  execute: async ({ name, labels, envVars }) => {
    const daytona = getDaytonaClient()
    try {
      const sandbox = await daytona.v2.createFromBuild(SANDBOX_IMAGE, {
        name,
        env: envVars,
        labels,
        // Delete the sandbox one hour after creation, as nothing else cleans it up
        // No idle timeout, not even a project default: a quiet stretch must not delete the sandbox early
        lifecyclePolicy: { timeoutSeconds: 60 * 60, onTimeout: 'delete', idleExpirySeconds: DISABLED },
      })

      return {
        sandboxId: sandbox.id,
      }
    } catch (e) {
      return {
        error: errorMessage(e),
      }
    }
  },
})

export const runCode = createTool({
  id: 'runCode',
  description:
    'Run code in a sandbox. Each run starts in a fresh interpreter, so no variables carry over between runs.',
  inputSchema: z.object({
    sandboxId: z.string().describe('The sandboxId for the sandbox to run the code'),
    code: z.string().describe('The code to run in the sandbox'),
    language: z
      .enum(['python', 'typescript', 'javascript'])
      .default('python')
      .describe('Language of the code. If not provided, python is used'),
    envs: z.record(z.string()).optional().describe('Custom environment variables for code execution.'),
    timeoutSeconds: z.number().optional().describe(`
          Maximum time in seconds to wait for execution to complete
      `),
  }),
  outputSchema: z
    .object({
      exitCode: z.number().describe('The exit code from the code execution'),
      stdout: z.string().optional().describe('The standard output from the code execution'),
      stderr: z.string().optional().describe('The standard error output from the code execution'),
      error: z.string().optional().describe('The exception raised by the code, if any'),
    })
    .or(
      z.object({
        error: z.string().describe('The error from a failed execution'),
      }),
    ),
  execute: async ({ sandboxId, code, language, envs, timeoutSeconds }, context) => {
    try {
      const sandbox = await getSandboxById(sandboxId)
      const home = await getSandboxHome(sandbox)

      // An isolated interpreter starts clean for every run and accepts env per run
      const execution = await sandbox.runCode(code, {
        language,
        isolated: true,
        cwd: home,
        env: envs ?? {},
        timeoutSeconds,
      })

      return {
        exitCode: execution.process.exitCode ?? -1,
        stdout: execution.logs.stdout,
        stderr: execution.logs.stderr || undefined,
        error: execution.error ? `${execution.error.name}: ${execution.error.value}` : undefined,
      }
    } catch (e) {
      return {
        error: errorMessage(e),
      }
    }
  },
})

export const readFile = createTool({
  id: 'readFile',
  description: 'Read a file from the sandbox',
  inputSchema: z.object({
    sandboxId: z.string().describe('The sandboxId for the sandbox to read the file from'),
    path: z.string().describe('The path to the file to read'),
  }),
  outputSchema: z
    .object({
      content: z.string().describe('The content of the file'),
      path: z.string().describe('The path of the file that was read'),
    })
    .or(
      z.object({
        error: z.string().describe('The error from a failed file read'),
      }),
    ),
  execute: async ({ sandboxId, path }, context) => {
    try {
      const sandbox = await getSandboxById(sandboxId)
      const normalizedPath = normalizeSandboxPath(await getSandboxHome(sandbox), path)

      const fileContent = await sandbox.fs.readText(normalizedPath)

      return {
        content: fileContent,
        path: normalizedPath,
      }
    } catch (e) {
      return {
        error: errorMessage(e),
      }
    }
  },
})

export const writeFile = createTool({
  id: 'writeFile',
  description: 'Write a single file to the sandbox',
  inputSchema: z.object({
    sandboxId: z.string().describe('The sandboxId for the sandbox to write the file to'),
    path: z.string().describe('The path where the file should be written'),
    content: z.string().describe('The content to write to the file'),
  }),
  outputSchema: z
    .object({
      success: z.boolean().describe('Whether the file was written successfully'),
      path: z.string().describe('The path where the file was written'),
    })
    .or(
      z.object({
        error: z.string().describe('The error from a failed file write'),
      }),
    ),
  execute: async ({ sandboxId, path, content }, context) => {
    try {
      const sandbox = await getSandboxById(sandboxId)
      const normalizedPath = normalizeSandboxPath(await getSandboxHome(sandbox), path)

      await sandbox.fs.writeText(normalizedPath, content)

      return {
        success: true,
        path: normalizedPath,
      }
    } catch (e) {
      return {
        error: errorMessage(e),
      }
    }
  },
})

export const writeFiles = createTool({
  id: 'writeFiles',
  description: 'Write multiple files to the sandbox',
  inputSchema: z.object({
    sandboxId: z.string().describe('The sandboxId for the sandbox to write the files to'),
    files: z
      .array(
        z.object({
          path: z.string().describe('The path where the file should be written'),
          data: z.string().describe('The content to write to the file'),
        }),
      )
      .describe('Array of files to write, each with path and data'),
  }),
  outputSchema: z
    .object({
      success: z.boolean().describe('Whether all files were written successfully'),
      filesWritten: z.array(z.string()).describe('Array of file paths that were written'),
    })
    .or(
      z.object({
        error: z.string().describe('The error from a failed files write'),
      }),
    ),
  execute: async ({ sandboxId, files }, context) => {
    try {
      const sandbox = await getSandboxById(sandboxId)
      const home = await getSandboxHome(sandbox)
      files = files.map((file) => ({
        ...file,
        path: normalizeSandboxPath(home, file.path),
      }))

      const encoder = new TextEncoder()
      const result = await sandbox.fs.writeMany(
        Object.fromEntries(files.map((file) => [file.path, encoder.encode(file.data)])),
      )
      if (result.errors.length > 0) throw new Error(`Some files could not be written: ${result.errors.join('; ')}`)

      return {
        success: true,
        filesWritten: files.map((file) => file.path),
      }
    } catch (e) {
      return {
        error: errorMessage(e),
      }
    }
  },
})

export const listFiles = createTool({
  id: 'listFiles',
  description: 'List files and directories in a path within the sandbox',
  inputSchema: z.object({
    sandboxId: z.string().describe('The sandboxId for the sandbox to list files from'),
    path: z.string().default('/').describe('The directory path to list files from'),
  }),
  outputSchema: z
    .object({
      files: z
        .array(
          z.object({
            name: z.string().describe('The name of the file or directory'),
            path: z.string().describe('The full path of the file or directory'),
            isDirectory: z.boolean().describe('Whether this is a directory'),
          }),
        )
        .describe('Array of files and directories'),
      path: z.string().describe('The path that was listed'),
    })
    .or(
      z.object({
        error: z.string().describe('The error from a failed file listing'),
      }),
    ),
  execute: async ({ sandboxId, path }, context) => {
    try {
      const sandbox = await getSandboxById(sandboxId)
      const normalizedPath = normalizeSandboxPath(await getSandboxHome(sandbox), path ?? '/')

      const { items: fileList } = await sandbox.fs.list(normalizedPath)

      const basePath = normalizedPath.endsWith('/') ? normalizedPath.slice(0, -1) : normalizedPath

      return {
        files: fileList.map((file) => ({
          name: file.name,
          path: `${basePath}/${file.name}`,
          isDirectory: file.isDir,
        })),
        path: normalizedPath,
      }
    } catch (e) {
      return {
        error: errorMessage(e),
      }
    }
  },
})

export const deleteFile = createTool({
  id: 'deleteFile',
  description: 'Delete a file or directory from the sandbox',
  inputSchema: z.object({
    sandboxId: z.string().describe('The sandboxId for the sandbox to delete the file from'),
    path: z.string().describe('The path to the file or directory to delete'),
  }),
  outputSchema: z
    .object({
      success: z.boolean().describe('Whether the file was deleted successfully'),
      path: z.string().describe('The path that was deleted'),
    })
    .or(
      z.object({
        error: z.string().describe('The error from a failed file deletion'),
      }),
    ),
  execute: async ({ sandboxId, path }, context) => {
    try {
      const sandbox = await getSandboxById(sandboxId)
      const normalizedPath = normalizeSandboxPath(await getSandboxHome(sandbox), path)

      // Check if the path is a directory
      const fileInfo = await sandbox.fs.stat(normalizedPath)
      const isDirectory = fileInfo.isDir

      await sandbox.fs.remove(normalizedPath, { recursive: isDirectory })

      return {
        success: true,
        path: normalizedPath,
      }
    } catch (e) {
      return {
        error: errorMessage(e),
      }
    }
  },
})

export const createDirectory = createTool({
  id: 'createDirectory',
  description: 'Create a directory in the sandbox',
  inputSchema: z.object({
    sandboxId: z.string().describe('The sandboxId for the sandbox to create the directory in'),
    path: z.string().describe('The path where the directory should be created'),
  }),
  outputSchema: z
    .object({
      success: z.boolean().describe('Whether the directory was created successfully'),
      path: z.string().describe('The path where the directory was created'),
    })
    .or(
      z.object({
        error: z.string().describe('The error from a failed directory creation'),
      }),
    ),
  execute: async ({ sandboxId, path }, context) => {
    try {
      const sandbox = await getSandboxById(sandboxId)
      const normalizedPath = normalizeSandboxPath(await getSandboxHome(sandbox), path)

      await sandbox.fs.mkdir(normalizedPath, { mode: '0755' })

      return {
        success: true,
        path: normalizedPath,
      }
    } catch (e) {
      return {
        error: errorMessage(e),
      }
    }
  },
})

export const getFileInfo = createTool({
  id: 'getFileInfo',
  description: 'Get detailed information about a file or directory in the sandbox',
  inputSchema: z.object({
    sandboxId: z.string().describe('The sandboxId for the sandbox to get file information from'),
    path: z.string().describe('The path to the file or directory to get information about'),
  }),
  outputSchema: z
    .object({
      group: z.string().describe(`The group ID of the file or directory (e.g., '1001')`),
      isDir: z.boolean().describe('Whether this is a directory'),
      modTime: z.string().describe(`The last modified time in UTC format (e.g., '2025-04-18 22:47:34 +0000 UTC')`),
      mode: z.string().describe(`The file mode/permissions in symbolic format (e.g., '-rw-r--r--')`),
      name: z.string().describe('The name of the file or directory'),
      owner: z.string().describe(`The owner ID of the file or directory (e.g., '1001')`),
      permissions: z.string().describe(`The file permissions in octal format (e.g., '0644')`),
      size: z.number().describe('The size of the file or directory in bytes'),
    })
    .or(
      z.object({
        error: z.string().describe('The error from a failed file info request'),
      }),
    ),
  execute: async ({ sandboxId, path }, context) => {
    try {
      const sandbox = await getSandboxById(sandboxId)
      const normalizedPath = normalizeSandboxPath(await getSandboxHome(sandbox), path)

      const fileInfo = await sandbox.fs.stat(normalizedPath)

      return {
        group: fileInfo.group,
        isDir: fileInfo.isDir,
        modTime: fileInfo.modTime,
        mode: fileInfo.mode,
        name: fileInfo.name,
        owner: fileInfo.owner,
        permissions: fileInfo.permissions,
        size: fileInfo.size,
      }
    } catch (e) {
      return {
        error: errorMessage(e),
      }
    }
  },
})

export const checkFileExists = createTool({
  id: 'checkFileExists',
  description: 'Check if a file or directory exists in the sandbox',
  inputSchema: z.object({
    sandboxId: z.string().describe('The sandboxId for the sandbox to check file existence in'),
    path: z.string().describe('The path to check for existence'),
  }),
  outputSchema: z
    .object({
      exists: z.boolean().describe('Whether the file or directory exists'),
      path: z.string().describe('The path that was checked'),
      isDirectory: z.boolean().optional().describe('If the path exists, whether it is a directory'),
    })
    .or(
      z.object({
        error: z.string().describe('The error from a failed existence check'),
      }),
    ),
  execute: async ({ sandboxId, path }, context) => {
    try {
      const sandbox = await getSandboxById(sandboxId)
      const normalizedPath = normalizeSandboxPath(await getSandboxHome(sandbox), path)

      try {
        const fileInfo = await sandbox.fs.stat(normalizedPath)
        return {
          exists: true,
          path: normalizedPath,
          isDirectory: fileInfo.isDir,
        }
      } catch (e) {
        if (e instanceof DaytonaNotFoundError)
          return {
            exists: false,
            path: normalizedPath,
          }
        else throw e
      }
    } catch (e) {
      return {
        error: errorMessage(e),
      }
    }
  },
})

export const getFileSize = createTool({
  id: 'getFileSize',
  description: 'Get the size of a file or directory in the sandbox',
  inputSchema: z.object({
    sandboxId: z.string().describe('The sandboxId for the sandbox to get file size from'),
    path: z.string().describe('The path to the file or directory'),
    humanReadable: z
      .boolean()
      .default(false)
      .describe(`Whether to return size in human-readable format (e.g., '1.5 KB', '2.3 MB')`),
  }),
  outputSchema: z
    .object({
      size: z.number().describe('The size in bytes'),
      humanReadableSize: z.string().optional().describe('Human-readable size string if requested'),
      path: z.string().describe('The path that was checked'),
      isDirectory: z.boolean().describe('Whether this is a directory'),
    })
    .or(
      z.object({
        error: z.string().describe('The error from a failed size check'),
      }),
    ),
  execute: async ({ sandboxId, path, humanReadable }, context) => {
    try {
      const sandbox = await getSandboxById(sandboxId)
      const normalizedPath = normalizeSandboxPath(await getSandboxHome(sandbox), path)

      const fileInfo = await sandbox.fs.stat(normalizedPath)

      let humanReadableSize: string | undefined

      if (humanReadable) {
        const bytes = fileInfo.size
        const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
        if (bytes === 0) {
          humanReadableSize = '0 B'
        } else {
          const i = Math.floor(Math.log(bytes) / Math.log(1024))
          const size = (bytes / Math.pow(1024, i)).toFixed(1)
          humanReadableSize = `${size} ${sizes[i]}`
        }
      }

      return {
        size: fileInfo.size,
        humanReadableSize,
        path: normalizedPath,
        isDirectory: fileInfo.isDir,
      }
    } catch (e) {
      return {
        error: errorMessage(e),
      }
    }
  },
})

export const watchDirectory = createTool({
  id: 'watchDirectory',
  description:
    'Watch a directory in the sandbox for file changes for a while, then return the changes. The call returns only when the watch period ends, so run it together with the tool calls that change the files.',
  inputSchema: z.object({
    sandboxId: z.string().describe('The sandboxId for the sandbox to watch directory in'),
    path: z.string().describe('The directory path to watch for changes'),
    recursive: z.boolean().default(false).describe('Whether to watch subdirectories recursively'),
    watchDuration: z
      .number()
      .min(1)
      .max(120_000)
      .default(30_000)
      .describe('How long to watch for changes in milliseconds (default 30 seconds, at most 2 minutes)'),
  }),
  outputSchema: z
    .object({
      watchStarted: z.boolean().describe('Whether the watch was started successfully'),
      path: z.string().describe('The path that was watched'),
      events: z
        .array(
          z.object({
            type: z.string().describe('The type of filesystem event'),
            name: z.string().describe('The name of the file that changed'),
            timestamp: z.string().describe('When the event occurred'),
          }),
        )
        .describe('Array of filesystem events that occurred during the watch period'),
    })
    .or(
      z.object({
        error: z.string().describe('The error from a failed directory watch'),
      }),
    ),
  execute: async ({ sandboxId, path, recursive, watchDuration }) => {
    try {
      const sandbox = await getSandboxById(sandboxId)
      const normalizedPath = normalizeSandboxPath(await getSandboxHome(sandbox), path)

      const events: { type: string; name: string; timestamp: string }[] = []
      const watch = await sandbox.fs.watchDir(
        normalizedPath,
        (event) => {
          events.push({ type: event.type, name: event.name, timestamp: new Date(event.timestampMs).toISOString() })
        },
        { recursive },
      )
      // Watch for the requested time, unless the watch ends early (for example when its connection drops)
      let timer: ReturnType<typeof setTimeout> | undefined
      const ended = await Promise.race([
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), watchDuration)
        }),
        watch.waitForExit().then((error) => error ?? new Error('the watch ended early')),
      ])
      clearTimeout(timer)
      if (ended !== 'timeout') {
        return {
          error: `Directory watch stopped after ${events.length} event(s): ${errorMessage(ended)}`,
        }
      }
      await watch.stop()

      return {
        watchStarted: true,
        path: normalizedPath,
        events,
      }
    } catch (e) {
      return {
        error: errorMessage(e),
      }
    }
  },
})

export const runCommand = createTool({
  id: 'runCommand',
  description: 'Run a shell command in the sandbox',
  inputSchema: z.object({
    sandboxId: z.string().describe('The sandboxId for the sandbox to run the command in'),
    command: z.string().describe('The shell command to execute'),
    envs: z.record(z.string()).optional().describe('Environment variables to set for the command'),
    workingDirectory: z
      .string()
      .optional()
      .describe('The working directory for command execution. If not specified, uses the sandbox working directory.'),
    timeoutSeconds: z
      .number()
      .optional()
      .describe(
        'Maximum time in seconds to wait for the command to complete. If not specified, the command can run for up to 10 minutes. 0 means wait indefinitely.',
      ),
    captureOutput: z.boolean().default(true).describe('Whether to capture stdout and stderr output'),
  }),
  outputSchema: z
    .object({
      success: z.boolean().describe('Whether the command executed successfully'),
      exitCode: z.number().describe('The exit code of the command'),
      stdout: z.string().describe('The standard output from the command'),
      stderr: z.string().describe('The standard error output from the command'),
      command: z.string().describe('The command that was executed'),
      executionTime: z.number().describe('How long the command took to execute in milliseconds'),
    })
    .or(
      z.object({
        error: z.string().describe('The error from a failed command execution'),
      }),
    ),
  execute: async ({ sandboxId, command, envs, workingDirectory, timeoutSeconds, captureOutput }, context) => {
    try {
      const sandbox = await getSandboxById(sandboxId)
      const home = await getSandboxHome(sandbox)

      const startTime = Date.now()
      const response = await sandbox.exec(command, {
        cwd: workingDirectory ? normalizeSandboxPath(home, workingDirectory) : home,
        env: envs ?? {},
        executionTimeoutSeconds: timeoutSeconds ?? 600,
      })

      const executionTime = Date.now() - startTime

      return {
        success: response.exitCode === 0,
        exitCode: response.exitCode ?? -1,
        stdout: captureOutput ? response.stdout : '',
        stderr: captureOutput ? response.stderr : '',
        command,
        executionTime,
      }
    } catch (e) {
      return {
        error: errorMessage(e),
      }
    }
  },
})
