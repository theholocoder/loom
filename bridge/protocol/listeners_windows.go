package protocol

func listening() ([]listener, *Error) {
	return nil, &Error{Code: "unsupported", Message: "listing listeners is not supported on Windows"}
}
