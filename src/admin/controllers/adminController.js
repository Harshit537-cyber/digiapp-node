const Admin = require("../models/Admin");
const User = require("../../models/User"); // Ensure User model is correctly imported
const Job = require("../../models/Job"); // Kept as is for context
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const fs = require("fs"); // Added for file system operations
const upload = require("../../middlewares/upload"); // Correct path based on your adminController.js location
const cloudinary = require("../../config/cloudinary"); // Correct path based on your adminController.js location
const Displayimage = require("../../models/DisplayPhoto");
const BloodRequest = require("../../models/BloodRequest");
const Business = require("../../models/Business");
const Item = require("../../models/Item");
const PlanConfig = require("../../models/PlanConfig");
// --- REGISTER API (For Admins - Created only by an authenticated Admin) ---
exports.adminRegister = async (req, res) => {
  try {
    const { mobile, fullName, gender, email, password } = req.body;

    if (!mobile || !fullName || !gender) {
      if (req.file && fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      return res.status(400).json({
        success: false,
        message: "Mobile, fullName, and gender are required"
      });
    }

    const cleanGender = gender.toString().trim().toLowerCase();
    const allowedGenders = ["male", "female", "other"];
    if (!allowedGenders.includes(cleanGender)) {
      if (req.file && fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      return res.status(400).json({
        success: false,
        message: "Gender must be male, female, or other"
      });
    }

    const cleanMobile = mobile.toString().trim();
    const existingUser = await User.findOne({ mobile: cleanMobile });
    if (existingUser) {
      if (req.file && fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      return res.status(409).json({
        success: false,
        message: "User or Admin already registered with this mobile number"
      });
    }

    if (email) {
      const cleanEmail = email.toString().trim().toLowerCase();
      const existingEmail = await User.findOne({ email: cleanEmail });
      if (existingEmail) {
        if (req.file && fs.existsSync(req.file.path)) {
          fs.unlinkSync(req.file.path);
        }
        return res.status(409).json({
          success: false,
          message: "User or Admin already registered with this email"
        });
      }
    }

    let profilePhotoUrl = "";
    if (req.file) {
      try {
        const uploadResult = await cloudinary.uploader.upload(req.file.path, {
          folder: "admin_profiles"
        });
        profilePhotoUrl = uploadResult.secure_url;
      } finally {
        if (fs.existsSync(req.file.path)) {
          fs.unlinkSync(req.file.path);
        }
      }
    } else if (req.body.profilePhoto) {
      profilePhotoUrl = req.body.profilePhoto;
    }

    let hashedPassword;
    if (password) {
      const salt = await bcrypt.genSalt(10);
      hashedPassword = await bcrypt.hash(password, salt);
    }

    const adminEmail = email ? email.toString().trim().toLowerCase() : `${cleanMobile}@admin.digiapp.com`;

    const newAdmin = new User({
      mobile: cleanMobile,
      fullName: fullName.toString().trim(),
      gender: cleanGender,
      role: "ADMIN",
      email: adminEmail,
      ...(profilePhotoUrl && { profilePhoto: profilePhotoUrl }),
      ...(hashedPassword && { password: hashedPassword }),
      status: "Active",
      isVerified: true
    });

    if (req.body.latitude && req.body.longitude) {
      newAdmin.location = {
        type: "Point",
        coordinates: [Number(req.body.longitude), Number(req.body.latitude)]
      };
    } else {
      newAdmin.set('location', undefined);
    }

    await newAdmin.save();

    const adminResponse = newAdmin.toObject();
    delete adminResponse.password;

    res.status(201).json({
      success: true,
      message: "Admin registered successfully",
      admin: adminResponse
    });
  } catch (error) {
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    console.error("Error in adminRegister:", error);
    res.status(500).json({
      success: false,
      message: "Server Error",
      error: error.message
    });
  }
};

// --- LOGIN API (For Admins) ---
exports.adminLogin = async (req, res) => {
  try {
    const { email, password } = req.body;
    const admin = await Admin.findOne({ email });

    if (!admin) {
      return res.status(404).json({ message: "Admin not found" });
    }

    const isMatch = await bcrypt.compare(password, admin.password);
    if (!isMatch) {
      return res.status(401).json({ message: "Invalid credentials" });
    }

    const token = jwt.sign(
      { id: admin._id, role: admin.role }, // Payload mein role add kiya
      process.env.JWT_SECRET,
      { expiresIn: "1d" },
    );

    // Response mein role add kar diya gaya hai
    res.status(200).json({
      message: "Login successful",
      token,
      admin: {
        id: admin._id,
        email: admin.email,
        role: admin.role,
      },
    });
  } catch (error) {
    console.error("Error in adminLogin:", error);
    res.status(500).json({ message: "Server Error", error: error.message });
  }
};

// Search Admins
exports.searchAdmins = async (req, res) => {
  try {
    const { query } = req.query;

    if (!query) {
      return res.status(400).json({ message: "Search term is required" });
    }

    const [userAdmins, legacyAdmins] = await Promise.all([
      User.find({
        role: { $regex: /^admin$/i },
        $or: [
          { fullName: { $regex: query, $options: 'i' } },
          { mobile: { $regex: query, $options: 'i' } },
          { email: { $regex: query, $options: 'i' } }
        ]
      }).select('-password').lean(),
      Admin.find({
        $or: [
          { name: { $regex: query, $options: 'i' } },
          { email: { $regex: query, $options: 'i' } }
        ]
      }).select('-password').lean()
    ]);

    const combined = [...userAdmins, ...legacyAdmins];

    res.status(200).json({
      count: combined.length,
      admins: combined
    });
  } catch (error) {
    res.status(500).json({ message: "Search failed", error: error.message });
  }
};

exports.getAllAdmins = async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const skip = (page - 1) * limit;

    const userAdminQuery = { role: { $regex: /^admin$/i } };

    const [userAdmins, legacyAdmins, totalUserAdmins, totalLegacyAdmins] = await Promise.all([
      User.find(userAdminQuery)
        .select("-password")
        .sort({ createdAt: -1 })
        .lean(),
      Admin.find()
        .select("-password")
        .sort({ createdAt: -1 })
        .lean(),
      User.countDocuments(userAdminQuery),
      Admin.countDocuments()
    ]);

    const combinedAdmins = [...userAdmins, ...legacyAdmins].sort(
      (a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)
    );

    const totalAdmins = totalUserAdmins + totalLegacyAdmins;
    const paginatedAdmins = combinedAdmins.slice(skip, skip + limit);

    res.status(200).json({
      page,
      limit,
      totalAdmins,
      totalPages: Math.ceil(totalAdmins / limit),
      admins: paginatedAdmins
    });
  } catch (error) {
    console.error("Error in getAllAdmins:", error);
    res.status(500).json({ message: "Server Error", error: error.message });
  }
};

exports.updateAdmin = async (req, res) => {
  try {
    const { id } = req.params;
    const { fullName, name, mobile, gender, email, password, status } = req.body;

    // Check if admin exists in User model (role: "ADMIN") or legacy Admin model
    let admin = await User.findOne({ _id: id, role: "ADMIN" });
    let isUserModel = true;

    if (!admin) {
      admin = await Admin.findById(id);
      if (admin) isUserModel = false;
    }

    if (!admin) {
      if (req.file && fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      return res.status(404).json({ success: false, message: "Admin not found" });
    }

    const updateData = {};

    if (fullName || name) {
      updateData.fullName = (fullName || name).toString().trim();
      if (!isUserModel) updateData.name = (fullName || name).toString().trim();
    }

    if (mobile) {
      const cleanMobile = mobile.toString().trim();
      const existingMobile = await User.findOne({ mobile: cleanMobile, _id: { $ne: id } });
      if (existingMobile) {
        if (req.file && fs.existsSync(req.file.path)) {
          fs.unlinkSync(req.file.path);
        }
        return res.status(409).json({
          success: false,
          message: "Another user or admin is already registered with this mobile number"
        });
      }
      updateData.mobile = cleanMobile;
    }

    if (gender) {
      const cleanGender = gender.toString().trim().toLowerCase();
      const allowedGenders = ["male", "female", "other"];
      if (!allowedGenders.includes(cleanGender)) {
        if (req.file && fs.existsSync(req.file.path)) {
          fs.unlinkSync(req.file.path);
        }
        return res.status(400).json({
          success: false,
          message: "Gender must be male, female, or other"
        });
      }
      updateData.gender = cleanGender;
    }

    if (email) {
      const cleanEmail = email.toString().trim().toLowerCase();
      const existingEmail = await User.findOne({ email: cleanEmail, _id: { $ne: id } });
      if (existingEmail) {
        if (req.file && fs.existsSync(req.file.path)) {
          fs.unlinkSync(req.file.path);
        }
        return res.status(409).json({
          success: false,
          message: "Another user or admin is already registered with this email"
        });
      }
      updateData.email = cleanEmail;
    }

    if (password) {
      const salt = await bcrypt.genSalt(10);
      updateData.password = await bcrypt.hash(password, salt);
    }

    if (status && ["Active", "Blocked"].includes(status)) {
      updateData.status = status;
    }

    // Profile photo upload
    if (req.file) {
      try {
        const uploadResult = await cloudinary.uploader.upload(req.file.path, {
          folder: "admin_profiles"
        });
        updateData.profilePhoto = uploadResult.secure_url;
      } finally {
        if (fs.existsSync(req.file.path)) {
          fs.unlinkSync(req.file.path);
        }
      }
    } else if (req.body.profilePhoto) {
      updateData.profilePhoto = req.body.profilePhoto;
    }

    let updatedAdmin = null;
    if (isUserModel) {
      updatedAdmin = await User.findByIdAndUpdate(
        id,
        { $set: updateData },
        { new: true }
      ).select("-password");
    } else {
      updatedAdmin = await Admin.findByIdAndUpdate(
        id,
        { $set: updateData },
        { new: true }
      ).select("-password");
    }

    res.status(200).json({
      success: true,
      message: "Admin updated successfully",
      admin: updatedAdmin
    });
  } catch (error) {
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    console.error("Error in updateAdmin:", error);
    res.status(500).json({
      success: false,
      message: "Server Error",
      error: error.message
    });
  }
};

// --- DELETE ADMIN ---
exports.deleteAdmin = async (req, res) => {
  try {
    const { id } = req.params;

    let admin = await User.findOneAndDelete({ _id: id, role: "ADMIN" });
    if (!admin) {
      admin = await Admin.findByIdAndDelete(id);
    }

    if (!admin) {
      return res.status(404).json({
        success: false,
        message: "Admin not found"
      });
    }

    // Optional Cloudinary photo cleanup if admin had profilePhoto
    if (admin.profilePhoto) {
      try {
        const publicId = admin.profilePhoto.split('/').pop().split('.')[0];
        await cloudinary.uploader.destroy(`admin_profiles/${publicId}`);
      } catch (err) {
        console.error("Cloudinary profile photo delete error:", err.message);
      }
    }

    res.status(200).json({
      success: true,
      message: "Admin deleted successfully"
    });
  } catch (error) {
    console.error("Error in deleteAdmin:", error);
    res.status(500).json({
      success: false,
      message: "Server Error",
      error: error.message
    });
  }
};

exports.getDashboardStats = async (req, res) => {
  try {
    // 1. Total Users
    const totalUsers = await User.countDocuments();

    // 2. New Today (Users joined in last 24 hours)
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const newToday = await User.countDocuments({
      createdAt: { $gte: startOfToday },
    });

    // 3. Active Now (Users who did something in the last 15 minutes)
    const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);
    const activeNow = await User.countDocuments({
      updatedAt: { $gte: fifteenMinutesAgo },
    });

    // 4. Monthly Active (Users active in last 30 days)
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const monthlyActive = await User.countDocuments({
      updatedAt: { $gte: thirtyDaysAgo },
    });

    const totalJobs = await Job.countDocuments();
    const partTimeJobs = await Job.countDocuments({ jobCategory: "PART_TIME_JOB" });

    // 6. Full Time Jobs Count

    const fullTimeJobs = await Job.countDocuments({ jobCategory: "FULL_TIME_JOB" });
    const activeLocalJobs = await Job.countDocuments({
      jobCategory: "LOCAL_JOB",
      status: "active"
    });


    const totalBusinesses = await Business.countDocuments();

    const liteBusinesses = await Business.countDocuments({ "subscription.planName": "Lite" }); // LITE COUNT
    const proPlusBusinesses = await Business.countDocuments({ "subscription.planName": "Pro+" }); // PRO+ COUNT
    const trialBusinesses = await Business.countDocuments({ "subscription.planName": "Trial" });
    const totalItems = await Item.countDocuments();
    // 7. Total Blood Requests Count
    const totalBloodRequests = await BloodRequest.countDocuments();

    const totalDownloads = 0; // Placeholder

    res.status(200).json({
      success: true,
      data: {
        totalUsers,
        newToday,
        activeNow,
        monthlyActive,
        totalDownloads,
        totalJobs,
        partTimeJobs,
        fullTimeJobs,
        activeLocalJobs,
        totalBloodRequests,
        totalBusinesses,
        liteBusinesses,        // Added
        proPlusBusinesses,     // Added
        trialBusinesses,
        totalItems,
      },
    });
  } catch (error) {
    console.error("Error in getDashboardStats:", error);
    res.status(500).json({
      success: false,
      message: "Server Error",
      error: error.message,
    });
  }
};

//forAdmin

exports.getAllUsersForAdmin = async (req, res) => {
  try {
    const { search, type } = req.query;
    let query = {};

    if (search) {
      query.fullName = { $regex: search, $options: "i" };
    }

    if (type) {
      const typeValue = type.trim();
      const typeLower = typeValue.toLowerCase();

      if (typeLower === "all") {
        query.role = {
          $in: ["SERVICE_PROVIDER", "BUSINESS_SHOPS", "JOB_SEEKER", "GENERAL_USER"],
        };
      }
      else if (["male", "female", "other"].includes(typeLower)) {
        query.gender = typeLower;
      }
      else if (typeLower === "service provider") {
        query.role = "SERVICE_PROVIDER";
      } else if (typeLower === "general user") {
        query.role = "GENERAL_USER";
      } else if (typeLower === "business/shop" || typeLower === "business shop" || typeLower === "business/shops") {
        query.role = "BUSINESS_SHOPS";
      } else if (typeLower === "job seeker") {
        query.role = "JOB_SEEKER";
      }
      else {
        query.$or = [
          { city: { $regex: typeValue, $options: "i" } },
          { state: { $regex: typeValue, $options: "i" } },
          { country: { $regex: typeValue, $options: "i" } },
          { address: { $regex: typeValue, $options: "i" } },
        ];
      }
    }

    const users = await User.find(query).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: users.length,
      data: users,
    });
  } catch (error) {
    console.error("Error in getAllUsersForAdmin:", error);
    res.status(500).json({ message: "Server Error", error: error.message });
  }
};
// --- BLOCK / UNBLOCK USER ---
exports.toggleUserStatus = async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: "User not found" });

    user.status = user.status === "Active" ? "Blocked" : "Active";

    await user.save();

    res.status(200).json({
      success: true,
      message: `User status changed to ${user.status}`,
      data: user,
    });
  } catch (error) {
    console.error("Error in toggleUserStatus:", error);
    res.status(500).json({ message: "Server Error", error: error.message });
  }
};



exports.createUserByAdmin = async (req, res) => {
  let profilePhoto = "";
  let uploadedFilePath = req.file ? req.file.path : null;

  try {
    const {
      mobile,
      email,
      password,
      fullName,
      gender,
      role,
      location,
      address,
      city,
      state,
      country,
      bloodGroup,
      status = "Active",
      credits = 0,
      isVerified = false,
    } = req.body;

    if (!mobile || !email || !password || !fullName || !gender || !role) {
      if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
        fs.unlinkSync(uploadedFilePath);
      }
      return res.status(400).json({
        message: "Mobile, email, password, fullName, gender, and role are required.",
      });
    }

    const existingUser = await User.findOne({
      $or: [{ mobile }, { email }],
    });

    if (existingUser) {
      if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
        fs.unlinkSync(uploadedFilePath);
      }
      const duplicateField = existingUser.mobile === mobile ? "mobile number" : "email";
      return res.status(400).json({
        message: `User with this ${duplicateField} already exists.`,
      });
    }

    if (req.file) {
      if (!fs.existsSync(req.file.path)) {
        return res.status(500).json({
          message: "Server Error: Uploaded file not found on disk.",
        });
      }

      const result = await cloudinary.uploader.upload(req.file.path, {
        folder: "user_profile_photos",
      });
      profilePhoto = result.secure_url;

      if (fs.existsSync(req.file.path)) {
        try {
          fs.unlinkSync(req.file.path);
          uploadedFilePath = null;
        } catch (unlinkError) {
          console.error(unlinkError.message);
        }
      }
    }

    const newUser = new User({
      mobile,
      email,
      password,
      fullName,
      gender,
      role,
      location: location ? JSON.parse(location) : undefined,
      address,
      city,
      state,
      country,
      profilePhoto,
      bloodGroup,
      status,
      credits,
      isVerified,
    });

    await newUser.save();

    const userResponse = newUser.toObject();
    delete userResponse.password;

    res.status(201).json({
      success: true,
      message: "User created successfully by admin",
      user: userResponse,
    });

  } catch (error) {
    if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
      try {
        fs.unlinkSync(uploadedFilePath);
      } catch (unlinkError) {
        console.error(unlinkError.message);
      }
    }

    if (error.name === "ValidationError") {
      return res.status(400).json({ message: "Validation Error", error: error.message });
    }
    res.status(500).json({ message: "Server Error", error: error.message });
  }
};
// --- NEW: UPDATE USER BY ADMIN (Adapted for UserSchema and image upload) ---
exports.updateUserByAdmin = async (req, res) => {
  console.log("----- updateUserByAdmin called -----");
  console.log("Request Body:", req.body);
  console.log("Request File:", req.file);

  const userId = req.params.id;
  const updateData = {};
  let uploadedFilePath = req.file ? req.file.path : null;

  try {
    const {
      mobile,
      fullName,
      gender,
      location,
      address,
      city,
      state,
      country,
      role,
      bloodGroup,
      status,
      credits,
      isVerified,
    } = req.body;

    if (mobile) updateData.mobile = mobile;
    if (fullName) updateData.fullName = fullName;
    if (gender) updateData.gender = gender;
    if (location) updateData.location = JSON.parse(location); // Assuming location comes as a stringified GeoJSON object
    if (address) updateData.address = address;
    if (city) updateData.city = city;
    if (state) updateData.state = state;
    if (country) updateData.country = country;
    if (role) updateData.role = role;
    if (bloodGroup) updateData.bloodGroup = bloodGroup;
    if (status) updateData.status = status;
    if (credits !== undefined) updateData.credits = credits;
    if (isVerified !== undefined) updateData.isVerified = isVerified;

    const user = await User.findById(userId);
    if (!user) {
      // Clean up uploaded file if user not found
      if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
        try {
          fs.unlinkSync(uploadedFilePath);
          console.log("Local file cleaned up (user not found).");
        } catch (unlinkError) {
          console.error(
            "Failed to unlink local file (user not found):",
            unlinkError.message,
          );
        }
      }
      return res.status(404).json({ message: "User not found" });
    }

    // Handle image upload if a new file is provided
    if (req.file) {
      console.log("New file detected for upload. Path:", req.file.path);
      console.log(
        "Does file exist at Multer path before Cloudinary upload?",
        fs.existsSync(req.file.path),
      );

      if (!fs.existsSync(req.file.path)) {
        console.error(
          "ERROR: New file does not exist at path before Cloudinary upload:",
          req.file.path,
        );
        return res
          .status(500)
          .json({ message: "Server Error: Uploaded file not found on disk." });
      }

      // If an old profile photo exists, delete it from Cloudinary
      if (user.profilePhoto) {
        console.log(
          "Old profile photo found. Attempting to delete from Cloudinary.",
        );
        const publicId = user.profilePhoto.split("/").pop().split(".")[0];
        try {
          await cloudinary.uploader.destroy(`user_profile_photos/${publicId}`);
          console.log("Old Cloudinary image deleted successfully.");
        } catch (cloudinaryError) {
          console.error(
            "Error deleting old Cloudinary image:",
            cloudinaryError.message,
          );
        }
      }
      const result = await cloudinary.uploader.upload(req.file.path, {
        folder: "user_profile_photos",
      });
      updateData.profilePhoto = result.secure_url;
      console.log(
        "New Cloudinary upload successful. URL:",
        updateData.profilePhoto,
      );

      // Delete the local file after uploading to Cloudinary
      console.log("Attempting to delete local file:", req.file.path);
      if (fs.existsSync(req.file.path)) {
        try {
          fs.unlinkSync(req.file.path);
          console.log("Local file deleted successfully.");
          uploadedFilePath = null; // Mark as deleted
        } catch (unlinkError) {
          console.error(
            "Error deleting local file after Cloudinary upload (update):",
            unlinkError.message,
          );
        }
      } else {
        console.warn(
          "Local file not found for deletion after Cloudinary upload (update), it might have been deleted already.",
        );
      }
    } else if (req.body.profilePhoto === "" && user.profilePhoto) {
      // Explicit request to remove existing photo
      console.log("Explicit request to remove existing profile photo.");
      const publicId = user.profilePhoto.split("/").pop().split(".")[0];
      try {
        await cloudinary.uploader.destroy(`user_profile_photos/${publicId}`);
        console.log(
          "Old Cloudinary image deleted (explicit remove) successfully.",
        );
      } catch (cloudinaryError) {
        console.error(
          "Error deleting old Cloudinary image (explicit remove):",
          cloudinaryError.message,
        );
      }
      updateData.profilePhoto = ""; // Clear the profilePhoto field in the database
    }

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { $set: updateData },
      { new: true, runValidators: true },
    );
    console.log("User updated in DB:", updatedUser._id);

    res.status(200).json({
      success: true,
      message: "User updated successfully by admin",
      user: updatedUser,
    });
  } catch (error) {
    console.error("Error in updateUserByAdmin:", error);

    if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
      try {
        fs.unlinkSync(uploadedFilePath);
        console.log("Local file cleaned up in error handler.");
      } catch (unlinkError) {
        console.error(
          "Failed to unlink local file in error handler:",
          unlinkError.message,
        );
      }
    }

    if (error.name === "ValidationError") {
      return res
        .status(400)
        .json({ message: "Validation Error", error: error.message });
    }
    if (error.code === 11000) {
      // Duplicate key error (e.g., mobile)
      return res
        .status(400)
        .json({ message: "Duplicate mobile number", error: error.message });
    }
    res.status(500).json({ message: "Server Error", error: error.message });
  }
};

// --- NEW: DELETE USER BY ADMIN ---
exports.deleteUserByAdmin = async (req, res) => {
  try {
    const user = await User.findByIdAndDelete(req.params.id);

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    if (user.profilePhoto) {
      console.log("Deleting Cloudinary profile photo for user:", user._id);
      const publicId = user.profilePhoto.split("/").pop().split(".")[0];
      try {
        await cloudinary.uploader.destroy(`user_profile_photos/${publicId}`);
        console.log("Cloudinary profile photo deleted successfully.");
      } catch (cloudinaryError) {
        console.error(
          "Error deleting Cloudinary profile photo:",
          cloudinaryError.message,
        );
      }
    }

    res.status(200).json({
      success: true,
      message: "User deleted successfully by admin",
    });
  } catch (error) {
    console.error("Error in deleteUserByAdmin:", error);
    res.status(500).json({ message: "Server Error", error: error.message });
  }
};

// Assuming you have these for jobs, keeping them as is for context.
exports.getAllJobsForAdmin = async (req, res) => {
  try {
    const jobs = await Job.find().sort({ createdAt: -1 });
    res.status(200).json({
      success: true,
      count: jobs.length,
      data: jobs,
    });
  } catch (error) {
    console.error("Error in getAllJobsForAdmin:", error);
    res.status(500).json({ message: "Server Error", error: error.message });
  }
};

exports.adminUpdateJob = async (req, res) => {
  console.log("----- adminUpdateJob called -----");
  console.log("Request Body:", req.body);
  console.log("Request File:", req.file);

  const { id } = req.params;
  const updateData = { ...req.body }; // Start with all body fields
  let uploadedFilePath = req.file ? req.file.path : null;

  try {
    const job = await Job.findById(id);
    if (!job) {
      if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
        try {
          fs.unlinkSync(uploadedFilePath);
          console.log("Local job file cleaned up (job not found).");
        } catch (unlinkError) {
          console.error(
            "Failed to unlink local job file (job not found):",
            unlinkError.message,
          );
        }
      }
      return res.status(404).json({ message: "Job not found" });
    }

    // Handle image upload if a new file is provided for the job
    if (req.file) {
      console.log("New file detected for job upload. Path:", req.file.path);
      console.log(
        "Does file exist at Multer path before Cloudinary upload?",
        fs.existsSync(req.file.path),
      );

      if (!fs.existsSync(req.file.path)) {
        console.error(
          "ERROR: New job file does not exist at path before Cloudinary upload:",
          req.file.path,
        );
        return res
          .status(500)
          .json({
            message: "Server Error: Uploaded job file not found on disk.",
          });
      }

      // If an old job image exists, delete it from Cloudinary
      if (job.jobImage) {
        // Assuming 'jobImage' is the field name in your Job model
        console.log(
          "Old job image found. Attempting to delete from Cloudinary.",
        );
        const publicId = job.jobImage.split("/").pop().split(".")[0];
        try {
          await cloudinary.uploader.destroy(`job_images/${publicId}`); // Specify a folder for job images
          console.log("Old Cloudinary job image deleted successfully.");
        } catch (cloudinaryError) {
          console.error(
            "Error deleting old Cloudinary job image:",
            cloudinaryError.message,
          );
        }
      }
      const result = await cloudinary.uploader.upload(req.file.path, {
        folder: "job_images", // Specify a folder in Cloudinary
      });
      updateData.jobImage = result.secure_url; // Assuming 'jobImage' is the field name
      console.log(
        "New Cloudinary job upload successful. URL:",
        updateData.jobImage,
      );

      // Delete the local file after uploading to Cloudinary
      console.log("Attempting to delete local job file:", req.file.path);
      if (fs.existsSync(req.file.path)) {
        try {
          fs.unlinkSync(req.file.path);
          console.log("Local job file deleted successfully.");
          uploadedFilePath = null; // Mark as deleted
        } catch (unlinkError) {
          console.error(
            "Error deleting local job file after Cloudinary upload (update):",
            unlinkError.message,
          );
        }
      } else {
        console.warn(
          "Local job file not found for deletion after Cloudinary upload (update), it might have been deleted already.",
        );
      }
    } else if (req.body.jobImage === "" && job.jobImage) {
      // Explicit request to remove existing photo
      console.log("Explicit request to remove existing job image.");
      const publicId = job.jobImage.split("/").pop().split(".")[0];
      try {
        await cloudinary.uploader.destroy(`job_images/${publicId}`);
        console.log(
          "Old Cloudinary job image deleted (explicit remove) successfully.",
        );
      } catch (cloudinaryError) {
        console.error(
          "Error deleting old Cloudinary job image (explicit remove):",
          cloudinaryError.message,
        );
      }
      updateData.jobImage = ""; // Clear the jobImage field in the database
    }

    const updatedJob = await Job.findByIdAndUpdate(
      id,
      { $set: updateData },
      { new: true, runValidators: true },
    );
    console.log("Job updated in DB:", updatedJob._id);

    res.status(200).json({
      success: true,
      message: "Job updated successfully",
      data: updatedJob,
    });
  } catch (error) {
    console.error("Error in adminUpdateJob:", error);
    // Clean up uploaded file in case of any error
    if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
      try {
        fs.unlinkSync(uploadedFilePath);
        console.log("Local job file cleaned up in error handler.");
      } catch (unlinkError) {
        console.error(
          "Failed to unlink local job file in error handler:",
          unlinkError.message,
        );
      }
    }
    res.status(500).json({ message: "Server Error", error: error.message });
  }
};

// --- NEW: DELETE JOB BY ADMIN (with image deletion) ---
exports.adminDeleteJob = async (req, res) => {
  try {
    const { id } = req.params;
    const deletedJob = await Job.findByIdAndDelete(id);

    if (!deletedJob) {
      return res.status(404).json({ message: "Job not found" });
    }

    if (deletedJob.jobImage) {
      console.log("Deleting Cloudinary job image for job:", deletedJob._id);
      const publicId = deletedJob.jobImage.split("/").pop().split(".")[0];
      try {
        await cloudinary.uploader.destroy(`job_images/${publicId}`);
        console.log("Cloudinary job image deleted successfully.");
      } catch (cloudinaryError) {
        console.error(
          "Error deleting Cloudinary job image:",
          cloudinaryError.message,
        );
      }
    }

    res.status(200).json({
      success: true,
      message: "Job deleted successfully",
    });
  } catch (error) {
    console.error("Error in adminDeleteJob:", error);
    res.status(500).json({ message: "Server Error", error: error.message });
  }
};

exports.displayImage = async (req, res) => {
  try {
    const { adminId } = req.params;
    console.log("admin Id : ", adminId);

    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ message: "No images uploaded" });
    }

    // Convert files to array of paths
    // const imagePaths = req.files.map(file =>
    //   `uploads/${file.filename}`
    // );
    const imagePaths = req.files.map(
      (file) => `${req.protocol}://${req.get("host")}/uploads/${file.filename}`,
    );

    // Check if document already exists
    let existing = await Displayimage.findOne({ adminId });

    if (existing) {
      // Add new images to existing array
      existing.photo.push(...imagePaths); // spread is important
      await existing.save();

      return res.json({
        success: true,
        message: "Images added successfully",
        data: existing,
      });
    } else {
      // Create new document
      const newImageDoc = await Displayimage.create({
        adminId,
        photo: imagePaths, // DO NOT wrap inside []
      });

      return res.json({
        success: true,
        message: "Images saved successfully",     
        data: newImageDoc,
      });
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: err.message });
  }
};




exports.createPlan = async (req, res) => {
  try {
    const { planId, name, price, credits, category, duration, description } = req.body;

    if (category === 'SUBSCRIPTION' && (!duration || duration === 'NONE')) {
      return res.status(400).json({
        success: false,
        message: "Subscription plans must have a duration (MONTHLY or YEARLY)!"
      });
    }

    const existing = await PlanConfig.findOne({ planId });
    if (existing) {
      return res.status(400).json({ success: false, message: "Plan ID already exists!" });
    }

    const newPlan = await PlanConfig.create({
      planId,
      name,
      price,
      credits: category === 'CREDIT' ? credits : 0,
      category,
      duration: category === 'SUBSCRIPTION' ? duration : 'NONE',
      description
    });

    res.status(201).json({
      success: true,
      message: "Plan created successfully!",
      data: newPlan
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};


exports.updatePlan = async (req, res) => {
  try {
    const { planId } = req.params;

    const updatedPlan = await PlanConfig.findOneAndUpdate(
      { planId },
      { $set: req.body },
      { new: true, runValidators: true }
    );

    if (!updatedPlan) {
      return res.status(404).json({
        success: false,
        message: "Plan not found with the given ID"
      });
    }

    return res.status(200).json({
      success: true,
      message: "Plan updated successfully",
      data: updatedPlan
    });

  } catch (error) {
    const statusCode = error.name === 'ValidationError' ? 400 : 500;
    res.status(statusCode).json({
      success: false,
      message: error.message || "Internal Server Error"
    });
  }
};

exports.updateShopPlan = async (req, res) => {
  try {
    const { planId } = req.params;

    const validShopPlans = ["shop_plan", "shop_lite", "shop_pro"];

    if (!validShopPlans.includes(planId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid Plan ID. This endpoint only updates Shop Plan, Shop Lite, or Shop Pro."
      });
    }

    const updatedPlan = await PlanConfig.findOneAndUpdate(
      { planId },
      { $set: req.body },
      { new: true, runValidators: true }
    );

    if (!updatedPlan) {
      return res.status(404).json({
        success: false,
        message: `Plan with ID '${planId}' was not found in the system.`
      });
    }

    return res.status(200).json({
      success: true,
      message: `${planId.replace("_", " ").toUpperCase()} updated successfully`,
      data: updatedPlan
    });

  } catch (error) {
    console.error("Update Plan Error:", error);
    const statusCode = error.name === 'ValidationError' ? 400 : 500;
    return res.status(statusCode).json({
      success: false,
      message: error.message || "Internal Server Error"
    });
  }
};


exports.deletePlan = async (req, res) => {
  try {
    const { planId } = req.params;

    if (!planId) {
      return res.status(400).json({ success: false, message: "Plan ID is required!" });
    }

    const deletedPlan = await PlanConfig.findOneAndDelete({ planId });

    if (!deletedPlan) {
      return res.status(404).json({
        success: false,
        message: `Plan with ID '${planId}' not found!`
      });
    }

    return res.status(200).json({
      success: true,
      message: "Plan deleted successfully",
      deletedId: planId
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Internal Server Error",
      error: error.message
    });
  }
};

exports.getPlans = async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const skip = (page - 1) * limit;

    const [plans, totalPlans] = await Promise.all([
      PlanConfig.find()
        .sort({ category: 1, price: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      PlanConfig.countDocuments()
    ]);

    res.status(200).json({
      success: true,
      results: plans.length,
      pagination: {
        totalItems: totalPlans,
        totalPages: Math.ceil(totalPlans / limit),
        currentPage: page,
        limit: limit
      },
      data: plans
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Error fetching plans",
      error: error.message
    });
  }
};


exports.getPlanById = async (req, res) => {
  try {
    const { planId } = req.params;

    const plan = await PlanConfig.findOne({ planId }).lean();

    if (!plan) {
      return res.status(404).json({
        success: false,
        message: `Plan with ID ${planId} not found!`
      });
    }

    res.status(200).json({
      success: true,
      data: plan
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Error fetching plan details",
      error: error.message
    });
  }
};


exports.searchPlans = async (req, res) => {
  try {
    const { q } = req.query;

    let filter = {};

    if (q) {
      filter.$or = [
        { name: { $regex: q, $options: 'i' } },
        { description: { $regex: q, $options: 'i' } },
        { planId: { $regex: q, $options: 'i' } },
        { category: { $regex: q, $options: 'i' } }
      ];
    }

    const plans = await PlanConfig.find(filter).lean();

    res.status(200).json({
      success: true,
      count: plans.length,
      data: plans
    });

  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};


// user shops card plans list

exports.getPlansByName = async (req, res) => {
  try {
    let { name } = req.query;

    if (!name) {
      return res.status(400).json({ success: false, message: "Plan name is required" });
    }
    let searchName = name.replace(/\s/g, '+');

    searchName = searchName.trim();

    console.log("Original from URL:", name);
    console.log("Fixed Search Name:", searchName);

    const plans = await PlanConfig.find({
      category: 'SUBSCRIPTION',
      name: searchName
    }).sort({ price: 1 });

    if (plans.length === 0) {
      return res.status(404).json({
        success: false,
        message: `No plans found for ${searchName}.`
      });
    }

    return res.status(200).json({
      success: true,
      data: plans
    });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.getShopPlanById = async (req, res) => {
  try {
    const { planId } = req.params;

    const plan = await PlanConfig.findOne({ planId });

    if (!plan) {
      return res.status(404).json({
        success: false,
        message: "Plan not found!"
      });
    }

    return res.status(200).json({
      success: true,
      data: plan
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Server error",
      error: error.message
    });
  }
};


