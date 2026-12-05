package pricing

import "testing"

func TestTotal(t *testing.T) {
	if Total(12.5, 2) != 25 {
		t.Fatal("incorrect total")
	}
}
