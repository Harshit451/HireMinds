const mongoose = require('mongoose');

/**
 * Practical regular expression for email validation.
 * Supports standard local-part characters (including '+', '.', '-'),
 * domain names with hyphens, and TLDs of two or more characters (e.g., .com, .technology).
 */
const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

/**
 * Expected format for standard bcrypt password hashes:
 * - Starts with $2a$, $2b$, or $2y$
 * - Two-digit cost parameter (e.g., 10, 12) followed by $
 * - 53 characters from the bcrypt base64 character set (./A-Za-z0-9)
 * Total length is exactly 60 characters. Plaintext passwords will be rejected.
 */
const BCRYPT_HASH_REGEX = /^\$2[aby]\$[0-9]{2}\$[A-Za-z0-9./]{53}$/;

/**
 * Serialization transform function for JSON and plain Object outputs.
 * - Formats MongoDB `_id` into a string `id` property compatible with existing frontend contracts.
 * - Strips internal properties: `_id` and `__v`.
 * - Strips `passwordHash` to ensure credential leakage is prevented during serialization,
 *   even if passwordHash was explicitly selected in a database query.
 *
 * NOTE: Serialization transforms are an added layer of safety.
 * Controllers handling authentication must still explicitly return safe, selected fields
 * and never rely solely on serialization to filter sensitive data.
 */
function transformUser(doc, ret) {
  if (ret._id) {
    ret.id = ret._id.toString();
    delete ret._id;
  }
  delete ret.__v;
  delete ret.passwordHash;
  return ret;
}

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      maxlength: [100, 'Name cannot exceed 100 characters'],
      validate: {
        validator: function (value) {
          return typeof value === 'string' && value.trim().length > 0;
        },
        message: 'Name cannot be empty or whitespace-only',
      },
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [EMAIL_REGEX, 'Please enter a valid email address'],
    },
    passwordHash: {
      type: String,
      required: [true, 'Password hash is required'],
      select: false,
      match: [BCRYPT_HASH_REGEX, 'Invalid password hash format'],
    },
    role: {
      type: String,
      required: [true, 'Role is required'],
      enum: {
        values: ['seeker', 'recruiter'],
        message: 'Role must be either seeker or recruiter',
      },
      default: 'seeker',
    },
    company: {
      type: String,
      trim: true,
      default: '',
      validate: {
        // Must use a regular function so `this` references the Mongoose document.
        // NOTE: Future update operations (e.g., findOneAndUpdate) must ensure
        // that context and validators (`runValidators: true`, `context: 'query'`) are enabled
        // or validate the updated role/company combination before persisting.
        validator: function (value) {
          if (this && this.role === 'recruiter') {
            return typeof value === 'string' && value.trim().length > 0;
          }
          return true;
        },
        message: 'Company name is required for recruiters',
      },
    },
    avatar: {
      type: String,
      default: '',
      trim: true,
    },
  },
  {
    // Automatically manages `createdAt` and `updatedAt`.
    // NOTE: Supabase uses snake_case `created_at`, while Mongoose timestamps use camelCase `createdAt`.
    timestamps: true,
    toJSON: {
      transform: transformUser,
    },
    toObject: {
      transform: transformUser,
    },
  }
);

const User = mongoose.model('User', userSchema);

module.exports = User;
