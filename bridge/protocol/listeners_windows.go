package protocol

func unsupported() *Error {
	return &Error{Code: "unsupported", Message: "listing listeners is not supported on Windows"}
}

func listening() ([]listener, *Error) {
	return nil, unsupported()
}

func processTree(int) ([]int, *Error) {
	return nil, unsupported()
}

func alive(int) bool {
	return false
}

func terminate(int) {}

func kill(int) {}
