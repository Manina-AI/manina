// manina lets Manina AI use your phone from the terminal.
package main

import (
	"os"

	"manina.ai/cli/internal/cli"
)

func main() { os.Exit(cli.Main(os.Args[1:])) }
