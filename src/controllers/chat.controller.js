const Message = require("../models/message.model");
const mongoose = require("mongoose");
const User = require("../models/User");
const Admin = require("../admin/models/Admin");
const Job = require("../models/Job");
const Item = require("../models/Item");
const Business = require("../models/Business");

const resolvePosterProfile = async (userId) => {
  if (!userId || !mongoose.Types.ObjectId.isValid(userId)) return null;

  const user = await User.findById(userId)
    .select("fullName profilePhoto role")
    .lean();
  if (user) {
    return {
      _id: user._id,
      fullName: user.fullName || "Unknown User",
      profilePhoto: user.profilePhoto || null,
      role: user.role,
    };
  }

  const admin = await Admin.findById(userId).select("name role").lean();
  if (admin) {
    return {
      _id: admin._id,
      fullName: admin.name || "Admin",
      profilePhoto: null,
      role: admin.role || "ADMIN",
    };
  }

  return null;
};

const getPostContext = async (moduleType, referenceId) => {
  if (!moduleType || !referenceId || !mongoose.Types.ObjectId.isValid(referenceId)) {
    return null;
  }

  let title = "";
  let postImage = null;
  let posterId = null;

  if (moduleType === "Job") {
    const job = await Job.findById(referenceId).select("title images userId").lean();
    if (!job) return null;
    title = job.title || "";
    postImage = Array.isArray(job.images) && job.images.length > 0 ? job.images[0] : null;
    posterId = job.userId;
  } else if (moduleType === "Item") {
    const item = await Item.findById(referenceId).select("title images user").lean();
    if (!item) return null;
    title = item.title || "";
    postImage = Array.isArray(item.images) && item.images.length > 0 ? item.images[0] : null;
    posterId = item.user;
  } else if (moduleType === "Business") {
    const business = await Business.findById(referenceId)
      .select("businessName businessImages coverPhoto userId")
      .lean();
    if (!business) return null;
    title = business.businessName || "";
    postImage =
      Array.isArray(business.businessImages) && business.businessImages.length > 0
        ? business.businessImages[0]
        : business.coverPhoto || null;
    posterId = business.userId;
  } else {
    return null;
  }

  const poster = await resolvePosterProfile(posterId);

  return {
    moduleType,
    referenceId,
    title,
    postImage,
    poster,
  };
};

const attachPostContextToMessages = async (messages) => {
  const cache = new Map();
  return Promise.all(
    messages.map(async (msg) => {
      const key = `${msg.moduleType || ""}_${msg.referenceId || ""}`;
      if (!cache.has(key)) {
        cache.set(key, getPostContext(msg.moduleType, msg.referenceId));
      }
      const postContext = await cache.get(key);
      return {
        ...msg,
        postContext,
      };
    })
  );
};

exports.getChatHistory = async (req, res) => {
  try {
    const { roomID } = req.query; 

    if (!roomID) {
      return res.status(400).json({ message: "roomID is required" });
    }

    const history = await Message.find({ roomID })
      .sort({ timestamp: 1 })
      .populate("sender", "fullName profilePhoto")
      .populate("receiver", "fullName profilePhoto")
      .lean();

    const enrichedHistory = await attachPostContextToMessages(history);

    res.status(200).json(enrichedHistory);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getInbox = async (req, res) => {
  try {
    const myUserId = new mongoose.Types.ObjectId(req.user.userId || req.user.id);

    const inbox = await Message.aggregate([
      {
        $match: {
          $or: [{ sender: myUserId }, { receiver: myUserId }]
        }
      },
      { $sort: { timestamp: -1 } },
      {
        $group: {
          _id: "$roomID",
          lastMessage: { $first: "$$ROOT" }
        }
      },
      {
        $addFields: {
          otherUserId: {
            $cond: {
              if: { $eq: ["$lastMessage.sender", myUserId] },
              then: "$lastMessage.receiver",
              else: "$lastMessage.sender"
            }
          }
        }
      },
      {
        $lookup: {
          from: "users", 
          localField: "otherUserId",
          foreignField: "_id",
          as: "userDetails"
        }
      },
      { $unwind: { path: "$userDetails", preserveNullAndEmptyArrays: true } },
      {
        $project: {
          roomID: "$_id",
          text: "$lastMessage.text",
          timestamp: "$lastMessage.timestamp",
          moduleType: "$lastMessage.moduleType", 
          referenceId: "$lastMessage.referenceId", 
          user: {
            _id: { $ifNull: ["$userDetails._id", "$otherUserId"] },
            fullName: { $ifNull: ["$userDetails.fullName", "Unknown User"] },
            profilePic: "$userDetails.profilePhoto",
            profilePhoto: "$userDetails.profilePhoto"
          }
        }
      },
      { $sort: { timestamp: -1 } }
    ]);

    const enrichedInbox = await Promise.all(
      inbox.map(async (item) => {
        let userObj = item.user;
        if (userObj && userObj.fullName === "Unknown User" && userObj._id) {
          const fallbackProfile = await resolvePosterProfile(userObj._id);
          if (fallbackProfile) {
            userObj = {
              _id: fallbackProfile._id,
              fullName: fallbackProfile.fullName,
              profilePic: fallbackProfile.profilePhoto,
              profilePhoto: fallbackProfile.profilePhoto,
            };
          }
        }

        const postContext = await getPostContext(item.moduleType, item.referenceId);

        return {
          ...item,
          user: userObj,
          postContext,
        };
      })
    );

    res.status(200).json(enrichedInbox);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getChatMessages =  async (req, res) => {
  try {
    const myId = new mongoose.Types.ObjectId(req.user.userId || req.user.id); 
    const { otherUserId } = req.params; 

    if (!otherUserId) {
      return res.status(400).json({ message: "Other User ID is required" });
    }

    const otherId = new mongoose.Types.ObjectId(otherUserId);
    const messages = await Message.find({
      $or: [
        { sender: myId, receiver: otherId }, 
        { sender: otherId, receiver: myId }  
      ]
    })
    .sort({ timestamp: 1 }) 
    .populate("sender", "fullName profilePhoto")
    .populate("receiver", "fullName profilePhoto")
    .lean();

    const enrichedMessages = await attachPostContextToMessages(messages);

    console.log(`Found ${enrichedMessages.length} messages between ${myId} and ${otherId}`);

    res.status(200).json(enrichedMessages);
  } catch (error) {
    console.error("Error fetching history by User ID:", error);
    res.status(500).json({ error: error.message });
  }
};

exports.deleteMessage = async (req, res) => {
  try {
    const { messageId } = req.params;
    const myId = req.user.userId || req.user.id; 

    const message = await Message.findById(messageId);

    if (!message) {
      return res.status(404).json({ message: "Message not found" });
    }

    if (message.sender.toString() !== myId.toString()) {
      return res.status(403).json({ message: "You can only delete your own messages" });
    }
    await Message.findByIdAndDelete(messageId);
    res.status(200).json({ message: "Message deleted successfully" });

  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};