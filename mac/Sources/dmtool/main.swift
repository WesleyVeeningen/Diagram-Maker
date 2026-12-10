import Foundation

// Command-line tool: render a sheet to PNG with no window. The commands live in DMTool.swift, so
// the tests call them without starting a process.
exit(await DMTool.run(Array(CommandLine.arguments.dropFirst())))
