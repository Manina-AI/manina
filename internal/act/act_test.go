package act

import "testing"

func TestReadAndDecide(t *testing.T) {
	r, err := Read([]byte(`{"op":"TAP","op_prob":0.9,"step":"step 1","step_text":"Open Settings","point":{"x":100,"y":200},"present_prob":0.95,"confidence":0.9,"latency_ms":300,"plan":null}`))
	if err != nil {
		t.Fatal(err)
	}
	if d := Decide(r, AutoMinOpProb); d.Kind != "tap" || d.X != 100 || d.Y != 200 {
		t.Fatalf("decide: %+v", d)
	}
	r.OpProb = 0.5
	if d := Decide(r, AutoMinOpProb); d.Kind != "handback" || d.Reason != "unsure" {
		t.Fatalf("unsure: %+v", d)
	}
	if _, err := Read([]byte(`{"op":"JUMP","op_prob":0.9,"step":"x","latency_ms":1}`)); err != ErrInvalid {
		t.Fatal("bad op accepted")
	}
	done, _ := Read([]byte(`{"op":"DONE","op_prob":0.8,"step":"done","latency_ms":1}`))
	if Decide(done, AutoMinOpProb).Kind != "done" {
		t.Fatal("done")
	}
	swipe, _ := Read([]byte(`{"op":"SWIPE_UP","op_prob":0.8,"step":"step 2","latency_ms":1}`))
	if d := Decide(swipe, AutoMinOpProb); d.Kind != "swipe" || d.Direction != "up" {
		t.Fatalf("swipe: %+v", d)
	}
}

func TestHistoryLine(t *testing.T) {
	yes := true
	if got := HistoryLine(Tap(270, 600, 540, 1200), &yes); got != `{"action": "tap", "x": 500, "y": 500} -> screen changed` {
		t.Fatal(got)
	}
	if got := HistoryLine(Action{Action: "type", Text: "你好"}, nil); got != `{"action": "type", "text": "你好"} -> unknown` {
		t.Fatal(got)
	}
}

func TestPlan(t *testing.T) {
	if got := FormatPlan(PlanLines("1. Open Settings\n\n2) Tap WLAN\n")); got != "1. Open Settings\n2. Tap WLAN" {
		t.Fatal(got)
	}
}

func TestSteps(t *testing.T) {
	if AppFromStep("3. 打开设置") != "设置" || AppFromStep("Open Settings") != "Settings" || AppFromStep("打开 某个不存在的应用") != "" {
		t.Fatal("app from step")
	}
	if AppFromStep("打开备忘录") != "备忘录" {
		t.Fatal("iOS app from step")
	}
	if p := AppPackages("微信"); len(p) == 0 || p[0] != "com.tencent.mm" {
		t.Fatal(p)
	}
	if TextFromStep(`输入"你好"`) != "你好" || TextFromStep("Type hello world") != "hello world" || TextFromStep("点输入框") != "" {
		t.Fatal("text from step")
	}
}
