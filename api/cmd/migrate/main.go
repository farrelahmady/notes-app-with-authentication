package main

import (
	"fmt"
	"os"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Println("usage: migrate up|status")
		return
	}
	fmt.Println("migration command:", os.Args[1])
}
