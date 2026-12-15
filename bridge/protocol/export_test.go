package protocol

import "time"

func SetProbeSettleTimeout(d time.Duration) (restore func()) {
	was := probeSettleTimeout
	probeSettleTimeout = d
	return func() { probeSettleTimeout = was }
}

func SetUploadIdleTimeout(d time.Duration) (restore func()) {
	was := uploadIdleTimeout
	uploadIdleTimeout = d
	return func() { uploadIdleTimeout = was }
}

func SetClaudeStepsPage(n int) (restore func()) {
	was := stepsPage
	stepsPage = n
	return func() { stepsPage = was }
}
