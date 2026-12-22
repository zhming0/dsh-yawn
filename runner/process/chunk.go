package process

import "context"

// Chunk is one piece of a command's output, tagged with the stream it came
// from.
type Chunk struct {
	Data   []byte
	Stderr bool
}

// ChunkWriter publishes one of a command's output pipes as chunks on the exec
// stream. os/exec starts a copying goroutine for a writer like this one and
// Wait drains it before closing the pipe, so no output is dropped; blocking
// here applies backpressure, and a canceled context unblocks the writer so the
// command can be reaped.
type ChunkWriter struct {
	Chunks  chan<- Chunk
	Context context.Context
	Stderr  bool
}

func (w ChunkWriter) Write(data []byte) (int, error) {
	// io.Copy reuses its buffer, so the chunk owns its bytes.
	select {
	case w.Chunks <- Chunk{Data: append([]byte(nil), data...), Stderr: w.Stderr}:
		return len(data), nil
	case <-w.Context.Done():
		return 0, w.Context.Err()
	}
}
