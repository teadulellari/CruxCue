package audit

func Event(userID string) string {
	return "session:" + userID
}
