const fs = require("fs");
const businessService = require("../services/business.services");
const cloudinary = require("../config/cloudinary");
const Business = require("../models/Business");
const mongoose = require("mongoose");
const Review = require("../models/Review");
const BusinessCategory = require('../admin/models/BusinessCategory');
const ALLOWED_FIELDS = [
  "businessName",
  "details",
  "category",
  "subCategory",
  "location",
  "ownerName",
  "mobileNumber",
  "whatsappNumber",
  "backgroundImage",
  "services",
];
// --- Helper Function: Upload to Cloudinary ---
const uploadToCloudinary = async (filePath) => {
  if (!filePath) return null;
  try {
    const { secure_url } = await cloudinary.uploader.upload(filePath, {
      folder: "business_directory",
    });
    // Remove file from local server after successful upload
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    return secure_url;
  } catch (err) {
    // Remove file from local server even if upload fails
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    throw err;
  }
};

const getPublicId = (url) => {
  if (!url || typeof url !== "string") return null;
  const match = url.match(/\/upload\/(?:v\d+\/)?(.+)\.[^./]+$/);
  return match ? match[1] : null;
};

const deleteImage = async (url) => {
  try {
    const publicId = getPublicId(url);
    if (!publicId) return;
    await cloudinary.uploader.destroy(publicId);
  } catch (err) {
    console.error("Cloudinary delete failed:", url, err.message);
  }
};

const cleanupTempFiles = (files) => {
  if (!files) return;
  Object.values(files)
    .flat()
    .forEach((file) => {
      try {
        if (file?.path && fs.existsSync(file.path)) fs.unlinkSync(file.path);
      } catch (_) { }
    });
};

// subCategories array se naam nikalna (string ya object dono chalenge)
const getSubCategoryNames = (categoryDoc) => {
  const list = categoryDoc?.subCategories;
  if (!Array.isArray(list)) return null; // structure alag hai to check skip
  return list
    .map((s) => (typeof s === "string" ? s : s?.name || s?.title))
    .filter(Boolean)
    .map((s) => String(s).trim().toLowerCase());
};


// --- Helper Function: Get User ID from Request ---
const getUserId = (req) => req.user?.userId || req.user?._id || req.user?.id;

// --- 1. Register Business ---
const registerBusiness = async (req, res) => {
  try {
    const userId = getUserId(req);

    if (!userId) {
      return res.status(401).json({ success: false, message: "User authentication failed" });
    }

    const existingBusiness = await Business.findOne({ userId });
    if (existingBusiness) {
      cleanupTempFiles(req.files);
      return res.status(400).json({
        success: false,
        message: "You cannot register more than 1 shop"
      });
    }
    console.log(req.body)

    const { businessName, details, category, subCategory, location, address, locationName, ownerName, mobileNumber, whatsappNumber } = req.body;
    const { businessImages, nationalId, ownerImage } = req.files || {};

    if (!businessImages || businessImages.length === 0) {
      return res.status(400).json({ success: false, message: "Business image upload must compulsory" });
    }
    if (businessImages.length > 1) {
      return res.status(400).json({ success: false, message: "In Free Trial You have upload only 1 image." });
    }

    if (!nationalId || !ownerImage) {
      return res.status(400).json({ success: false, message: "Please upload all required images (ID and Owner Image)" });
    }
    const BusinessCategory = require('../admin/models/BusinessCategory');
    const catData = await BusinessCategory.findById(category);

    if (!catData) {
      return res.status(404).json({ success: false, message: "Selected Category not found" });
    }

    const cleanSubCategory = String(subCategory || "").trim().replace(/\r/g, '');
    const matchedSubCategory = Array.isArray(catData.subCategory)
      ? catData.subCategory.find(
          s => String(s).trim().replace(/\r/g, '').toLowerCase() === cleanSubCategory.toLowerCase()
        )
      : null;

    if (!matchedSubCategory) {
      return res.status(400).json({
        success: false,
        message: `Invalid sub-category. Please select a valid one from this category.`
      });
    }

    const businessImageUrls = await Promise.all(
      businessImages.map((file) => uploadToCloudinary(file.path))
    );
    const nationalIdUrl = await uploadToCloudinary(nationalId[0].path);
    const ownerImageUrl = await uploadToCloudinary(ownerImage[0].path);

    const resolvedLocationName = (
      locationName ||
      address ||
      (location && (location.locationName || location.address)) ||
      ""
    ).toString().trim();

    const businessData = {
      userId,
      businessName,
      details,
      category,
      subCategory: cleanSubCategory,
      location,
      locationName: resolvedLocationName,
      address,
      ownerName,
      mobileNumber,
      whatsappNumber,
      businessImages: businessImageUrls,
      nationalIdImage: nationalIdUrl,
      ownerImage: ownerImageUrl,
      status: ["Pending"],
      badge: ["None"],
      backgroundImage: "",
      services: [],
      subscription: {
        planName: "None",
        planType: "None",
        expiryDate: null,
        isTrialUsed: false
      }
    };

    const savedBusiness = await businessService.createBusiness(businessData);

    return res.status(201).json({
      success: true,
      message: "Business registered successfully",
      data: savedBusiness,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "An error occurred during business registration",
      error: error.message,
    });
  }
};

const addBusinessServiceListing = async (req, res) => {
  try {
    const loggedInUserId = req.user.id || req.user._id || req.user.userId;
    const { businessId, serviceTitle, serviceDetails } = req.body;

    // 1. Business Dhundo
    const business = await Business.findById(businessId);
    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }

    if (business.userId.toString() !== loggedInUserId.toString()) {
      return res.status(403).json({
        success: false,
        message: "Unauthorized! You can only add services to your own business."
      });
    }

    if (!business.status.includes("Active")) {
      return res.status(403).json({
        success: false,
        message: "Your subscription plan is not active."
      });
    }

    if (business.subscription.planName === "Trial") {
      return res.status(403).json({
        success: false,
        message: "Service listings are not allowed in the Free Trial. Please upgrade."
      });
    }

    const MAX_SERVICE_LIMIT = 5;
    if (business.services.length >= MAX_SERVICE_LIMIT) {
      return res.status(400).json({
        success: false,
        message: `You have reached the maximum limit of ${MAX_SERVICE_LIMIT} service listings.`
      });
    }

    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ success: false, message: "Please upload at least one image for the service." });
    }
    if (req.files.length > 1) {
      return res.status(400).json({ success: false, message: "Only 1 image is allowed per service listing." });
    }

    const result = await uploadToCloudinary(req.files[0].path);
    const imageUrl = result;

    // 8. Service Push and Save
    business.services.push({
      serviceTitle,
      serviceDetails,
      serviceImages: [imageUrl]
    });

    await business.save();

    return res.status(200).json({
      success: true,
      message: "Service listing added successfully!",
      totalServices: business.services.length,
      addedService: business.services[business.services.length - 1]
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Internal server error.",
      error: error.message
    });
  }
};

const getServiceListings = async (req, res) => {
  try {
    const { businessId } = req.params;

    const business = await Business.findById(businessId).select("services businessName");

    if (!business) {
      return res.status(404).json({
        success: false,
        message: "Business not found",
      });
    }

    return res.status(200).json({
      success: true,
      businessName: business.businessName,
      totalServices: business.services.length,
      services: business.services,
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Internal server error while fetching services.",
      error: error.message,
    });
  }
};

const addGalleryImages = async (req, res) => {
  try {
    const loggedInUserId = req.user.id || req.user._id || req.user.userId;
    const { businessId } = req.body;

    const business = await Business.findById(businessId);
    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }

    if (business.userId.toString() !== loggedInUserId.toString()) {
      return res.status(403).json({
        success: false,
        message: "Unauthorized! You can only manage your own business gallery."
      });
    }

    if (!business.status.includes("Active")) {
      return res.status(403).json({
        success: false,
        message: "Your business is not active. Please check your subscription status."
      });
    }

    const plan = business.subscription.planName;
    let limit = 0;

    if (plan === "Lite") {
      limit = 5;
    } else if (plan === "Pro+") {
      limit = 15;
    } else {
      return res.status(403).json({
        success: false,
        message: `Gallery images are not allowed in the ${plan} plan. Please upgrade.`
      });
    }

    const currentImagesCount = business.businessImages.length;
    const newFilesCount = req.files ? req.files.length : 0;

    if (newFilesCount === 0) {
      return res.status(400).json({ success: false, message: "No images provided for upload." });
    }

    if (currentImagesCount + newFilesCount > limit) {
      return res.status(400).json({
        success: false,
        message: `Limit exceeded! Your ${plan} plan allows only ${limit} images. You already have ${currentImagesCount}.`
      });
    }

    const uploadPromises = req.files.map((file) => uploadToCloudinary(file.path));
    const newImageUrls = await Promise.all(uploadPromises);

    business.businessImages.push(...newImageUrls);
    await business.save();

    return res.status(200).json({
      success: true,
      message: "Gallery images uploaded successfully!",
      totalImages: business.businessImages.length,
      limitForPlan: limit,
      gallery: business.businessImages
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Internal server error while uploading gallery images.",
      error: error.message
    });
  }
};

const getGalleryImages = async (req, res) => {
  try {
    const { businessId } = req.params;
    const business = await Business.findById(businessId).select("businessImages businessName");

    if (!business) {
      return res.status(404).json({
        success: false,
        message: "Business not found",
      });
    }

    return res.status(200).json({
      success: true,
      businessName: business.businessName,
      totalImages: business.businessImages.length,
      images: business.businessImages,
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Internal server error while fetching gallery images.",
      error: error.message,
    });
  }
};

const getAllBusinesses = async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const { lat, lng } = req.query;

    const radius = req.query.radius ? Math.min(parseInt(req.query.radius) || 5, 100) : null;

    const result = await businessService.getAllBusinesses(page, limit, lat, lng, radius);
    let businesses = result.businesses || [];

    if (businesses.length === 0) {
      return res.status(200).json({ success: true, data: result });
    }

    const categoryIds = businesses
      .map(b => b.category)
      .filter(id => mongoose.Types.ObjectId.isValid(id));
    const categoriesFromDb = await BusinessCategory.find({ _id: { $in: categoryIds } }).select('name');
    const catLookup = {};
    categoriesFromDb.forEach(c => { catLookup[c._id.toString()] = c.name; });

    const businessIds = businesses.map(b => new mongoose.Types.ObjectId(b._id));
    const ratingsData = await Review.aggregate([
      { $match: { businessId: { $in: businessIds } } },
      { $group: { _id: "$businessId", averageRating: { $avg: "$rating" }, totalReviews: { $sum: 1 } } }
    ]);

    const businessesWithRatings = businesses.map(business => {
      const b = business;
      const ratingInfo = ratingsData.find(r => r._id.toString() === b._id.toString());

      const distInKm = b.distance ? b.distance / 1000 : 0;
      const distanceBucket = Math.floor(distInKm / 5);

      return {
        ...b,
        coverPhoto: b.coverPhoto || "",
        category: catLookup[b.category?.toString()] || null,
        averageRating: ratingInfo ? parseFloat(ratingInfo.averageRating.toFixed(1)) : 0,
        totalReviews: ratingInfo ? ratingInfo.totalReviews : 0,
        distanceBucket: distanceBucket
      };
    });

    const getPlanPriority = (business) => {
      if (business.subscription?.planName === "Pro+" || (business.badge && business.badge.includes("Trusted"))) {
        return 3;
      }
      if (business.subscription?.planName === "Lite" || (business.badge && business.badge.includes("Verified"))) {
        return 2;
      }
      return 1;
    };

    businessesWithRatings.sort((a, b) => {
      if (a.distanceBucket !== b.distanceBucket) {
        return a.distanceBucket - b.distanceBucket;
      }

      const aPriority = getPlanPriority(a);
      const bPriority = getPlanPriority(b);
      if (bPriority !== aPriority) {
        return bPriority - aPriority;
      }

      if (b.averageRating !== a.averageRating) {
        return b.averageRating - a.averageRating;
      }

      return 0;
    });

    let finalData = { ...result, businesses: businessesWithRatings };

    return res.status(200).json({
      success: true,
      message: "Businesses retrieved successfully",
      data: finalData,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Failed to retrieve businesses",
      error: error.message,
    });
  }
};
// --- 3. Get Single Business By ID ---
const getBusinessById = async (req, res) => {
  try {
    const { id } = req.params;
    console.log("Fetching details for Business ID:", id);
    const business = await businessService.getBusinessById(id);

    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }
    console.log("Business found:", business.businessName);

    const reviews = await Review.find({ businessId: id })
      .populate("userId", "fullName profilePhoto")
      .sort("-createdAt");

    const totalReviews = reviews.length;
    const avg = totalReviews > 0
      ? reviews.reduce((sum, r) => sum + r.rating, 0) / totalReviews
      : 0;

    const businessData = business.toObject ? business.toObject() : business;
    console.log(`Stats: Total Reviews - ${totalReviews}, Avg Rating - ${avg.toFixed(1)}`);

    return res.status(200).json({
      success: true, data: {
        ...businessData,
        averageRating: parseFloat(avg.toFixed(1)),
        totalReviews: totalReviews,
        reviews: reviews
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Error fetching business details", error: error.message });
  }
};

// --- 4. Update Business ---
const updateBusiness = async (req, res) => {
  const newlyUploadedUrls = [];

  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid business id" });
    }

    const userId = getUserId(req);
    if (!userId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const existingBusiness = await businessService.getBusinessById(id);
    if (!existingBusiness) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }

    if (!existingBusiness.userId || existingBusiness.userId.toString() !== userId.toString()) {
      return res.status(403).json({ success: false, message: "You are not authorized to update this business" });
    }

    if (existingBusiness.isBlocked) {
      return res.status(403).json({ success: false, message: "This business is blocked" });
    }

    // 1. Sirf allowed fields
    const updateData = {};
    for (const key of ALLOWED_FIELDS) {
      if (req.body[key] !== undefined) updateData[key] = req.body[key];
    }

    // 2. form-data ke JSON strings parse karo
    for (const key of ["location", "services"]) {
      if (typeof updateData[key] === "string") {
        try {
          updateData[key] = JSON.parse(updateData[key]);
        } catch {
          return res.status(400).json({ success: false, message: `Invalid JSON in ${key}` });
        }
      }
    }

    if (updateData.location && updateData.location.type !== "Point") {
      return res.status(400).json({ success: false, message: "location.type must be 'Point'" });
    }

    // 3. Category / SubCategory validate (BusinessCategory model se)
    if (updateData.category !== undefined || updateData.subCategory !== undefined) {
      const categoryId = updateData.category || existingBusiness.category;

      if (!mongoose.Types.ObjectId.isValid(categoryId)) {
        return res.status(400).json({
          success: false,
          message: "Invalid category id. Send the category _id, not its name.",
        });
      }

      const categoryDoc = await BusinessCategory.findById(categoryId);
      if (!categoryDoc) {
        return res.status(400).json({ success: false, message: "Category not found" });
      }

      // subCategory check (sirf tab jab model me subCategories array ho)
      const subCategory = (updateData.subCategory ?? existingBusiness.subCategory ?? "")
        .toString()
        .trim();
      const allowedSubs = getSubCategoryNames(categoryDoc);

      if (allowedSubs && !allowedSubs.includes(subCategory.toLowerCase())) {
        return res.status(400).json({
          success: false,
          message: "Invalid subCategory for the selected category",
        });
      }

      if (updateData.subCategory !== undefined) updateData.subCategory = subCategory;
    }

    // 4. Images: nayi upload, purani DB update ke baad delete
    const files = req.files || {};
    const oldImagesToDelete = [];

    if (files.businessImages?.length > 0) {
      const uploaded = await Promise.all(
        files.businessImages.map(async (file) => {
          const url = await uploadToCloudinary(file.path);
          newlyUploadedUrls.push(url);
          return url;
        })
      );
      updateData.businessImages = uploaded;
      oldImagesToDelete.push(...(existingBusiness.businessImages || []));
    }

    if (files.nationalId?.[0]) {
      const url = await uploadToCloudinary(files.nationalId[0].path);
      newlyUploadedUrls.push(url);
      updateData.nationalIdImage = url;
      if (existingBusiness.nationalIdImage) oldImagesToDelete.push(existingBusiness.nationalIdImage);
    }

    if (files.ownerImage?.[0]) {
      const url = await uploadToCloudinary(files.ownerImage[0].path);
      newlyUploadedUrls.push(url);
      updateData.ownerImage = url;
      if (existingBusiness.ownerImage) oldImagesToDelete.push(existingBusiness.ownerImage);
    }

    // 5. DB update
    const updatedBusiness = await businessService.updateBusiness(id, updateData);

    // 6. Purani images delete
    if (oldImagesToDelete.length > 0) {
      await Promise.all(oldImagesToDelete.map(deleteImage));
    }

    return res.status(200).json({
      success: true,
      message: "Business updated successfully",
      data: updatedBusiness,
    });
  } catch (rawError) {
    if (newlyUploadedUrls.length > 0) {
      await Promise.all(newlyUploadedUrls.map(deleteImage));
    }

    const error = rawError?.error instanceof Error ? rawError.error : rawError;

    if (error?.name === "CastError" || error?.name === "ValidationError") {
      return res.status(400).json({ success: false, message: error.message });
    }

    console.error("updateBusiness error:", error);
    return res.status(500).json({ success: false, message: "Error updating business" });
  } finally {
    cleanupTempFiles(req.files);
  }
};
// --- 5. Delete Business ---
const deleteBusiness = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = getUserId(req);

    const business = await businessService.getBusinessById(id);
    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }

    // Authorization Check
    if (business.userId.toString() !== userId.toString()) {
      return res.status(403).json({ success: false, message: "You are not authorized to delete this business" });
    }

    await businessService.deleteBusiness(id);

    return res.status(200).json({
      success: true,
      message: "Business deleted successfully",
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Error deleting business", error: error.message });
  }
};

// --- 6. Get Pending Businesses (For Admin Review) ---
const getPendingBusinesses = async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const skip = (page - 1) * limit;

    const businesses = await Business.find({ status: 'Pending' })
      .sort({ createdAt: 1 })
      .skip(skip)
      .limit(limit);

    const totalBusinesses = await Business.countDocuments({ status: 'Pending' });

    return res.status(200).json({
      success: true,
      data: {
        businesses,
        totalBusinesses,
        totalPages: Math.ceil(totalBusinesses / limit),
        currentPage: page
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Error fetching pending businesses", error: error.message });
  }
};

// --- 7. Update Business Status (Approve/Reject) ---
const updateBusinessStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!['Approved', 'Rejected'].includes(status)) {
      return res.status(400).json({ success: false, message: "Invalid status. Must be 'Approved' or 'Rejected'" });
    }

    const business = await Business.findById(id);
    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }

    let updateFields = { status };

    const currentPlan = business.subscription?.planName;
    const isPaidPlan = ["Pro+", "Lite"].includes(currentPlan);
    const hasActiveTrial = currentPlan === "Trial" && business.subscription?.expiryDate && new Date(business.subscription.expiryDate) > new Date();

    const shouldActivateTrial = status === "Approved" && !isPaidPlan && !hasActiveTrial;
    if (shouldActivateTrial) {
      const trialExpiry = new Date();
      trialExpiry.setMonth(trialExpiry.getMonth() + 1);

      updateFields["subscription.planName"] = "Trial";
      updateFields["subscription.planType"] = "Trial";
      updateFields["subscription.expiryDate"] = trialExpiry;
      updateFields["subscription.isTrialUsed"] = true;
      updateFields["badge"] = ["Trial"];
    }

    const updatedBusiness = await Business.findByIdAndUpdate(id, updateFields, { new: true });

    if (status === "Approved") {
      try {
        const User = require("../models/User");
        const user = await User.findById(business.userId);
        if (user && user.fcmToken) {
          const { sendNotification } = require("../utils/notification");
          await sendNotification(
            user.fcmToken,
            "Free Trial Activated",
            "your free trail is activated",
            { type: "BUSINESS_APPROVAL", businessId: business._id.toString() }
          );
        }
      } catch (notifErr) {
        console.error("Error sending approval notification:", notifErr.message);
      }
    }

    if (!updatedBusiness) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }

    return res.status(200).json({ success: true, message: `Business status updated to ${status}`, data: updatedBusiness });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Error updating business status", error: error.message });
  }
};

// --- 8. Add Service to Business ---
const addServiceToBusiness = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = getUserId(req);
    const { serviceTitle, serviceDetails } = req.body;
    const serviceImageFile = req.file;

    const business = await businessService.getBusinessById(id);

    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }

    // Security Check: Owner check and status check
    if (business.userId.toString() !== userId.toString()) {
      return res.status(403).json({ success: false, message: "You are not authorized to add services to this business" });
    }

    if (business.status !== 'Approved') {
      return res.status(403).json({ success: false, message: "Business must be approved before adding services" });
    }

    const serviceImageUrl = await uploadToCloudinary(serviceImageFile?.path);

    const newService = {
      serviceTitle,
      serviceDetails,
      serviceImage: serviceImageUrl
    };

    const updatedBusiness = await businessService.addService(id, newService);

    return res.status(200).json({
      success: true,
      message: "Service added successfully",
      data: updatedBusiness,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Error adding service", error: error.message });
  }
};

// --- 9. Get Business Services ---
const getBusinessServices = async (req, res) => {
  try {
    const { id } = req.params;
    const business = await Business.findById(id).select("services");

    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }

    return res.status(200).json({
      success: true,
      data: business.services,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Error fetching services", error: error.message });
  }
};

// --- 10. Delete a Specific Service ---
const deleteServiceFromBusiness = async (req, res) => {
  try {
    const { id, serviceId } = req.params;
    const userId = getUserId(req);

    const business = await businessService.getBusinessById(id);

    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }

    if (business.userId.toString() !== userId.toString()) {
      return res.status(403).json({ success: false, message: "You are not authorized to delete this service" });
    }

    const updatedBusiness = await businessService.deleteService(id, serviceId);

    return res.status(200).json({
      success: true,
      message: "Service deleted successfully",
      data: updatedBusiness.services,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Error deleting service", error: error.message });
  }
};

// --- 11. Update a Specific Service ---
const updateServiceInBusiness = async (req, res) => {
  try {
    const { id, serviceId } = req.params;
    const userId = getUserId(req);
    const { serviceTitle, serviceDetails } = req.body;
    const serviceImageFile = req.file;

    const business = await businessService.getBusinessById(id);

    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }

    if (business.userId.toString() !== userId.toString()) {
      return res.status(403).json({ success: false, message: "You are not authorized to update this service" });
    }

    let updateFields = {};
    if (serviceTitle) updateFields.serviceTitle = serviceTitle;
    if (serviceDetails) updateFields.serviceDetails = serviceDetails;

    if (serviceImageFile) {
      const imageUrl = await uploadToCloudinary(serviceImageFile.path);
      updateFields.serviceImage = imageUrl;
    }

    const updatedBusiness = await businessService.updateService(id, serviceId, updateFields);

    if (!updatedBusiness) {
      return res.status(404).json({ success: false, message: "Service not found" });
    }

    return res.status(200).json({
      success: true,
      message: "Service updated successfully",
      data: updatedBusiness.services.find(s => s._id.toString() === serviceId)
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Error updating service", error: error.message });
  }
};


const getMyBusinesses = async (req, res) => {
  try {
    const userId = getUserId(req);

    if (!userId) {
      return res.status(401).json({ success: false, message: "Unauthorized access" });
    }

    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;

    const result = await businessService.getBusinessesByUserId(userId, page, limit);

    return res.status(200).json({
      success: true,
      message: "Your businesses retrieved successfully",
      data: result,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Error fetching your businesses",
      error: error.message,
    });
  }
};


// --- Update Background Image ---
const setBackgroundImage = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = getUserId(req);
    const bgImageFile = req.file;

    if (!bgImageFile) {
      return res.status(400).json({ success: false, message: "Please upload an image" });
    }

    const business = await businessService.getBusinessById(id);
    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }

    // Owner check
    if (business.userId.toString() !== userId.toString()) {
      return res.status(403).json({ success: false, message: "Unauthorized to change background" });
    }

    const imageUrl = await uploadToCloudinary(bgImageFile.path);
    const updatedBusiness = await businessService.updateBackgroundImage(id, imageUrl);

    return res.status(200).json({
      success: true,
      message: "Background image updated successfully",
      backgroundImage: updatedBusiness.backgroundImage
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Error updating background image", error: error.message });
  }
};

// --- Remove Background Image ---
const deleteBackgroundImage = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = getUserId(req);

    const business = await businessService.getBusinessById(id);
    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }

    if (business.userId.toString() !== userId.toString()) {
      return res.status(403).json({ success: false, message: "Unauthorized action" });
    }

    await businessService.removeBackgroundImage(id);

    return res.status(200).json({
      success: true,
      message: "Background image removed successfully"
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Error removing image", error: error.message });
  }
};

// --- Add Multiple Images to a Service ---
const addServiceImages = async (req, res) => {
  try {
    const { id, serviceId } = req.params;
    const userId = getUserId(req);
    const files = req.files;

    if (!files || files.length === 0) {
      return res.status(400).json({ success: false, message: "No images provided" });
    }

    const business = await businessService.getBusinessById(id);
    if (!business || business.userId.toString() !== userId.toString()) {
      return res.status(403).json({ success: false, message: "Unauthorized or business not found" });
    }

    // Upload all images to Cloudinary
    const imageUrls = await Promise.all(
      files.map((file) => uploadToCloudinary(file.path))
    );

    const updatedBusiness = await businessService.addImagesToService(id, serviceId, imageUrls);

    return res.status(200).json({
      success: true,
      message: "Images added to service successfully",
      data: updatedBusiness.services.id(serviceId)
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Error adding service images", error: error.message });
  }
};

// --- Remove a Single Image from Service ---
const deleteServiceImage = async (req, res) => {
  try {
    const { id, serviceId } = req.params;
    const { imageUrl } = req.body;
    const userId = getUserId(req);

    const business = await businessService.getBusinessById(id);
    if (!business || business.userId.toString() !== userId.toString()) {
      return res.status(403).json({ success: false, message: "Unauthorized action" });
    }

    await businessService.removeImageFromService(id, serviceId, imageUrl);

    return res.status(200).json({
      success: true,
      message: "Service image removed successfully"
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Error removing service image", error: error.message });
  }
};



// --- Add Extra Images to Business ---
const addMoreBusinessImages = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = getUserId(req);
    const files = req.files; // upload.array('businessImages')

    if (!files || files.length === 0) {
      return res.status(400).json({ success: false, message: "No images provided" });
    }

    const business = await businessService.getBusinessById(id);
    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }

    // Authorization Check
    if (business.userId.toString() !== userId.toString()) {
      return res.status(403).json({ success: false, message: "Unauthorized action" });
    }


    const newImageUrls = await Promise.all(
      files.map((file) => uploadToCloudinary(file.path))
    );

    // Database update
    const updatedBusiness = await businessService.addImagesToBusiness(id, newImageUrls);

    return res.status(200).json({
      success: true,
      message: "Images added successfully",
      data: updatedBusiness.businessImages
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Error adding images", error: error.message });
  }
};

// --- Remove a Specific Image from Business --- 
const deleteBusinessImage = async (req, res) => {
  try {
    const { id } = req.params;
    const { imageUrl } = req.body;
    const userId = getUserId(req);

    if (!imageUrl) {
      return res.status(400).json({ success: false, message: "Image URL is required" });
    }

    const business = await businessService.getBusinessById(id);
    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found" });
    }


    if (business.userId.toString() !== userId.toString()) {
      return res.status(403).json({ success: false, message: "Unauthorized action" });
    }


    const updatedBusiness = await businessService.removeImageFromBusiness(id, imageUrl);

    return res.status(200).json({
      success: true,
      message: "Image removed successfully",
      data: updatedBusiness.businessImages
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Error removing image", error: error.message });
  }
};

const searchBusinesses = async (req, res) => {
  try {
    const { q } = req.query;

    let query = {};
    if (q) {
      query.businessName = { $regex: q, $options: "i" };
    }

    const businesses = await Business.find(query).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: businesses.length,
      data: businesses,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Data fetch karne mein dikkat aayi",
      error: error.message,
    });
  }
};

const getMyPostedBusinesses = async (req, res) => {
  try {
    const idFromToken = req.user.userId;

    const businesses = await Business.find({
      userId: new mongoose.Types.ObjectId(idFromToken)
    })
      .sort({ createdAt: -1 })
      .lean();

    const formattedBusinesses = businesses.map((b) => ({
      ...b,
      locationName: b.locationName || b.location?.address || "",
    }));

    res.status(200).json({
      success: true,
      count: formattedBusinesses.length,
      data: formattedBusinesses,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Server Error",
      error: error.message,
    });
  }
};

const searchMyBusinesses = async (req, res) => {
  try {
    const idFromToken = req.user.userId;
    const { q } = req.query;

    if (!idFromToken) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    let filter = { userId: new mongoose.Types.ObjectId(idFromToken) };

    if (q) {
      filter.$or = [
        { businessName: { $regex: q, $options: "i" } },
        { details: { $regex: q, $options: "i" } },
        { ownerName: { $regex: q, $options: "i" } },
        { category: { $regex: q, $options: "i" } },
        { "services.serviceTitle": { $regex: q, $options: "i" } }
      ];
    }

    const results = await Business.find(filter).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: results.length,
      data: results,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Search Error",
      error: error.message,
    });
  }
};

module.exports = {
  registerBusiness,
  getAllBusinesses,
  getBusinessById,
  updateBusiness,
  deleteBusiness,
  getPendingBusinesses,
  updateBusinessStatus,
  addServiceToBusiness,
  getBusinessServices,
  deleteServiceFromBusiness,
  updateServiceInBusiness,
  getMyBusinesses,
  setBackgroundImage,
  deleteBackgroundImage,
  addServiceImages,
  deleteServiceImage,
  addMoreBusinessImages,
  deleteBusinessImage,
  searchBusinesses,
  getMyPostedBusinesses,
  searchMyBusinesses,
  addBusinessServiceListing,
  addGalleryImages
};