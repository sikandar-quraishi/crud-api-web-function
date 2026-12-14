// Turns database errors into clear HTTP responses
// eslint-disable-next-line no-unused-vars
export default function errorHandler(err, req, res, next) {
  if (err.name === 'ValidationError') return res.status(400).json({ error: err.message });
  if (err.name === 'CastError') return res.status(400).json({ error: 'Invalid id' });
  if (err.code === 11000) return res.status(409).json({ error: 'Email already exists' });
  if (err.name === 'SyntaxError' && err.type === 'entity.parse.failed')
    return res.status(400).json({ error: 'Invalid JSON body' });
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
}
