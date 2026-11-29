// Package shot turns a phone frame into what the model sees (a JPEG at most 540 wide, like the web Playground)
// and a small grayscale thumbnail to tell whether the screen changed after an action.
package shot

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/jpeg"
	_ "image/png"

	"golang.org/x/image/draw"
)

const (
	// UploadMaxWidth: the model is evaluated on 540-wide JPEGs; more only adds upload time.
	UploadMaxWidth = 540
	uploadQuality  = 85
	// uploadMaxBase64 keeps one request under the site's 2 MB proxy limit.
	uploadMaxBase64 = 1_900_000
	thumbW, thumbH  = 90, 195
)

// Shot is one frame: the upload (base64 JPEG and its size, the coordinates answers come back in), the frame's own
// size (device pixels for taps) and the thumbnail.
type Shot struct {
	Base64        string
	Width, Height int
	FrameW        int
	FrameH        int
	gray          []uint8
}

// Make decodes a PNG or JPEG frame.
func Make(frame []byte) (*Shot, error) {
	src, _, err := image.Decode(bytes.NewReader(frame))
	if err != nil {
		return nil, err
	}
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	if w > UploadMaxWidth {
		h = max(1, (h*UploadMaxWidth+w/2)/w)
		w = UploadMaxWidth
	}
	up := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.CatmullRom.Scale(up, up.Bounds(), src, b, draw.Src, nil)
	var enc string
	for _, q := range []int{uploadQuality, 75, 65, 55} {
		var buf bytes.Buffer
		if err := jpeg.Encode(&buf, up, &jpeg.Options{Quality: q}); err != nil {
			return nil, err
		}
		if enc = base64.StdEncoding.EncodeToString(buf.Bytes()); len(enc) <= uploadMaxBase64 {
			break
		}
	}
	thumb := image.NewGray(image.Rect(0, 0, thumbW, thumbH))
	draw.ApproxBiLinear.Scale(thumb, thumb.Bounds(), src, b, draw.Src, nil)
	return &Shot{Base64: enc, Width: w, Height: h, FrameW: b.Dx(), FrameH: b.Dy(), gray: thumb.Pix}, nil
}

// ToDevice maps a point in the upload to device pixels.
func (s *Shot) ToDevice(x, y float64) (int, int) {
	return int(x*float64(s.FrameW)/float64(s.Width) + 0.5), int(y*float64(s.FrameH)/float64(s.Height) + 0.5)
}

// Changed compares two thumbnails: pixels that moved by more than 24 levels, skipping the status bar (top 4%,
// its clock ticks). Measured on a calculator: one digit typed = 0.3-1.2% of pixels, unchanged = 0.00%; 0.1% is the line.
func Changed(before, after *Shot) bool {
	a, b := before.gray, after.gray
	if len(a) != len(b) || len(a) == 0 {
		return true
	}
	start := (len(a)/thumbW*4 + 99) / 100 * thumbW
	moved := 0
	for i := start; i < len(a); i++ {
		d := int(a[i]) - int(b[i])
		if d > 24 || d < -24 {
			moved++
		}
	}
	return float64(moved)/float64(len(a)-start) > 0.001
}
