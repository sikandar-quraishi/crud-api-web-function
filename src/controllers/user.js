// Controllers: the logic behind each /api/users endpoint
import User from '../models/user.js';

const notFound = (res) => res.status(404).json({ error: 'User not found' });

export async function getUsers(req, res) {
  res.json(await User.find().sort({ createdAt: -1 }).limit(100));
}

export async function createUser(req, res) {
  res.status(201).json(await User.create(req.body));
}

export async function getUserById(req, res) {
  const user = await User.findById(req.params.id);
  return user ? res.json(user) : notFound(res);
}

export async function updateUser(req, res) {
  const user = await User.findByIdAndUpdate(req.params.id, req.body, {
    new: true,
    runValidators: true,
  });
  return user ? res.json(user) : notFound(res);
}

export async function deleteUser(req, res) {
  const user = await User.findByIdAndDelete(req.params.id);
  return user ? res.status(204).end() : notFound(res);
}
