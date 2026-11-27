import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    adminRole: {
      type: String,
      enum: ["none", "superadmin", "finance", "support", "analyst"],
      default: "none",
    },
    suspended: { type: Boolean, default: false },
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 50,
    },

    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },

    password: {
      type: String,
      required: false,
      minlength: 8,
      default: null,
    },

    authProvider: {
      type: String,
      enum: ["local", "google"],
      default: "local",
    },

    googleUid: {
      type: String,
      default: null,
    },

    isVerified: {
      type: Boolean,
      default: false,
    },

    trialStartedAt: {
      type: Date,
      default: null,
    },

    trialExpiresAt: {
      type: Date,
      default: null,
    },

    twoFactorEnabled: {
      type: Boolean,
      default: false,
    },

    refreshToken: {
      type: String,
      default: null,
    },

    customDomain: {
      type: String,
      default: null,
      lowercase: true,
      trim: true,
    },
    customDomainToken: { type: String, default: null, select: false },
    customDomainVerifiedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
  },
);

userSchema.index(
  { customDomain: 1 },
  { unique: true, partialFilterExpression: { customDomain: { $type: "string" } } },
);

// const User = mongoose.models.User || mongoose.model("User", userSchema);
delete mongoose.models["User"];
const User = mongoose.models.User || mongoose.model("User", userSchema);
export default User;
