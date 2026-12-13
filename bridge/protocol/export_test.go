package protocol

import "time"

// SetProbeSettleTimeout bounds how long the OpenCode probe waits for its
// plugins to settle, until the returned func puts the bound back.
func SetProbeSettleTimeout(d time.Duration) (restore func()) {
	was := probeSettleTimeout
	probeSettleTimeout = d
	return func() { probeSettleTimeout = was }
}

// SetUploadIdleTimeout bounds how long an upload may go without a chunk,
// until the returned func puts the bound back.
func SetUploadIdleTimeout(d time.Duration) (restore func()) {
	was := uploadIdleTimeout
	uploadIdleTimeout = d
	return func() { uploadIdleTimeout = was }
}

func SetLeadAnswerTimeout(d time.Duration) (restore func()) {
	was := leadAnswerTimeout
	leadAnswerTimeout = d
	return func() { leadAnswerTimeout = was }
}

// SetClaudeStepsPage bounds the steps one claude.steps answer lists, until
// the returned func puts the bound back.
func SetClaudeStepsPage(n int) (restore func()) {
	was := stepsPage
	stepsPage = n
	return func() { stepsPage = was }
}
