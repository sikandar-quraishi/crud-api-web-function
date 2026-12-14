// Model — describes what a User looks like in MongoDB
import mongoose from 'mongoose';

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    age: { type: Number, min: 0 },
  },
  { timestamps: true } // adds createdAt / updatedAt automatically
);

export default mongoose.model('User', userSchema);
