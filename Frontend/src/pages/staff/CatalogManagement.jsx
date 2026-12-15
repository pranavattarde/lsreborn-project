import { getAuthToken } from '../../auth';
import React, { useState, useEffect, useCallback } from 'react';
import DialogPortal from '../../components/DialogPortal';
import { ShoppingBag, Plus, Trash2, Edit3, Image as ImageIcon, Coins, Search, Tag, Check, AlertCircle, X, Upload, Loader2, IndianRupee } from 'lucide-react';
import Card from '../../components/Card';
import AnimatedButton from '../../components/AnimatedButton';

const apiUrl = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
const CATEGORY_OPTIONS = ['Vehicles', 'VIP Perks', 'Currency', 'Businesses', 'Weapons & Gear', 'Custom Perks', 'General'];


const CatalogManagement = () => {
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState('');
    const [selectedCategory, setSelectedCategory] = useState('All');
    const [message, setMessage] = useState(null);

    // Modal state
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingItem, setEditingItem] = useState(null);
    const [modalError, setModalError] = useState(null);
    const [formData, setFormData] = useState({
        name: '',
        description: '',
        price_coins: 500,
        currency: 'LSR_COINS',
        image_url: '',
        category: 'Vehicles'
    });

    // Image upload state
    const [selectedFile, setSelectedFile] = useState(null);
    const [imagePreview, setImagePreview] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [uploadingStatus, setUploadingStatus] = useState('');

    // Delete confirmation state
    const [deletingId, setDeletingId] = useState(null);



    const closeEditor = () => {
        if (!submitting) {
            setSelectedFile(null);
            setIsModalOpen(false);
        }
    };
    const closeDelete = () => {
        if (!submitting) setDeletingId(null);
    };

    const fetchCatalog = useCallback(async () => {
        setLoading(true);
        try {
            const res = await fetch(`${apiUrl}/api/catalog?t=${Date.now()}`);
            if (res.ok) {
                const data = await res.json();
                setItems(Array.isArray(data) ? data : []);
            } else {
                setMessage({ type: 'error', text: 'Failed to fetch catalogue items.' });
            }
        } catch (err) {
            console.error("Error fetching catalog:", err);
            setMessage({ type: 'error', text: 'Error connecting to backend server.' });
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchCatalog();
    }, [fetchCatalog]);

    const openAddModal = () => {
        setEditingItem(null);
        setFormData({
            name: '',
            description: '',
            price_coins: 500,
            currency: 'LSR_COINS',
            image_url: '',
            category: 'Vehicles'
        });
        setSelectedFile(null);
        setImagePreview('');
        setModalError(null);
        setIsModalOpen(true);
    };

    const openEditModal = (item) => {
        setEditingItem(item);
        setFormData({
            name: item.name || '',
            description: item.description || '',
            price_coins: item.price_coins || 0,
            currency: item.currency || 'LSR_COINS',
            image_url: item.image_url || '',
            category: item.category || 'General'
        });
        setSelectedFile(null);
        setImagePreview(item.image_url || '');
        setModalError(null);
        setIsModalOpen(true);
    };

    const handleFileChange = (e) => {
        const file = e.target.files[0];
        if (!file) return;

        setSelectedFile(null);
        setImagePreview('');
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
            setModalError('Please select a valid image file (PNG, JPG, WEBP).');
            return;
        }

        if (!file.size || file.size > 5 * 1024 * 1024) {
            setModalError('Choose a nonempty image up to 5 MiB.');
            return;
        }

        setModalError(null);
        setSelectedFile(file);
        setFormData(current => ({ ...current, image_url: '' }));
    };

    useEffect(() => {
        if (!selectedFile) return;
        const url = URL.createObjectURL(selectedFile);
        setImagePreview(url);
        return () => URL.revokeObjectURL(url);
    }, [selectedFile]);

    const imageData = file => new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Could not read the selected image.'));
        reader.readAsDataURL(file);
    });

    const validateImageUrl = value => {
        if (!URL.canParse(value) || value.length > 500) return false;
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password;
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        setModalError(null);

        if (!formData.name.trim()) {
            setModalError('Item Name is required!');
            return;
        }

        if (!selectedFile && !validateImageUrl(formData.image_url.trim())) {
            setModalError('Choose an image or paste a valid HTTPS image URL.');
            return;
        }

        setSubmitting(true);
        let finalImageUrl = formData.image_url;

        try {
            const token = getAuthToken();
            // Step 1: Upload image to Cloudinary if local file chosen
            if (selectedFile) {
                setUploadingStatus('Uploading image to Cloudinary...');
                const uploadRes = await fetch(`${apiUrl}/api/catalog/upload`, {
                    method: 'POST',
                    signal: AbortSignal.timeout(75000),
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${token}`
                    },
                    body: JSON.stringify({ image: await imageData(selectedFile) })
                });

                const uploadData = await uploadRes.json();
                if (uploadRes.ok && uploadData.url) {
                    finalImageUrl = uploadData.url;
                    setSelectedFile(null);
                    setImagePreview(finalImageUrl);
                    setFormData(previous => ({ ...previous, image_url: finalImageUrl }));
                } else {
                    throw new Error(uploadData.message || 'Cloudinary upload failed.');
                }
            }

            // Step 2: Save item to catalog database
            setUploadingStatus('Saving item to Catalogue...');
            const url = editingItem 
                ? `${apiUrl}/api/catalog/${editingItem.id}`
                : `${apiUrl}/api/catalog`;
            const method = editingItem ? 'PUT' : 'POST';

            const payload = {
                ...formData,
                image_url: finalImageUrl
            };

            const res = await fetch(url, {
                method, signal: AbortSignal.timeout(75000),
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify(payload)
            });

            const data = await res.json();

            if (res.ok) {
                setMessage({
                    type: 'success',
                    text: editingItem ? 'Item updated successfully!' : 'New catalogue item added successfully!'
                });
                setIsModalOpen(false);
                fetchCatalog();
            } else {
                setModalError(data.message || 'Failed to save item.');
            }
        } catch (err) {
            console.error("Submit Error:", err);
            setModalError(err.message || 'Server connection error.');
        } finally {
            setSubmitting(false);
            setUploadingStatus('');
        }
    };

    const handleDelete = async (id) => {
        if (submitting) return;
        setSubmitting(true);
        try {
            const token = getAuthToken();
            const res = await fetch(`${apiUrl}/api/catalog/${id}`, {
                method: 'DELETE', signal: AbortSignal.timeout(75000),
                headers: {
                    'Authorization': `Bearer ${token}`
                },
            });
            if (res.ok) {
                setMessage({ type: 'success', text: 'Item deleted from catalogue.' });
                setDeletingId(null);
                fetchCatalog();
            } else {
                const data = await res.json();
                setMessage({ type: 'error', text: data.message || 'Failed to delete item.' });
            }
        } catch (err) {
            console.error("Delete error:", err);
            setMessage({ type: 'error', text: 'Error connecting to backend server.' });
        } finally {
            setSubmitting(false);
        }
    };

    const filteredItems = items.filter(item => {
        const matchesSearch = item.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
                              (item.description && item.description.toLowerCase().includes(searchTerm.toLowerCase()));
        const matchesCat = selectedCategory === 'All' || item.category === selectedCategory;
        return matchesSearch && matchesCat;
    });

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-gray-900/60 p-6 rounded-2xl border border-gray-800 backdrop-blur-md">
                <div>
                    <h2 className="text-2xl font-black text-white flex items-center gap-2 tracking-tight">
                        <ShoppingBag className="text-cyan-400" size={26} />
                        Catalogue & Shop Management
                    </h2>
                    <p className="text-gray-400 text-sm mt-1">
                        Add, edit, or remove items displayed in the public LSReborn Catalogue.
                    </p>
                </div>
                <AnimatedButton 
                    onClick={openAddModal} 
                    className="bg-cyan-500 hover:bg-cyan-400 shadow-lg shadow-cyan-500/20 px-5 py-2.5 flex items-center justify-center gap-2 text-sm font-semibold"
                >
                    <Plus size={18} />
                    Add Catalogue Item
                </AnimatedButton>
            </div>

            {/* Dashboard Main Notification Banner (Only for page level actions) */}
            {message && (
                <div className={`p-4 rounded-xl flex items-center justify-between border ${message.type === 'success' ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300' : 'bg-rose-950/40 border-rose-500/40 text-rose-300'}`}>
                    <div className="flex items-center gap-3">
                        {message.type === 'success' ? <Check size={20} /> : <AlertCircle size={20} />}
                        <span className="text-sm font-medium">{message.text}</span>
                    </div>
                    <button onClick={() => setMessage(null)} className="opacity-70 hover:opacity-100">
                        <X size={18} />
                    </button>
                </div>
            )}

            {/* Search & Category Filter */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="md:col-span-2 relative">
                    <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
                    <input
                        type="text"
                        placeholder="Search items by name or description..."
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        className="w-full bg-gray-900/80 border border-gray-800 rounded-xl pl-10 pr-4 py-2.5 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-cyan-500/50 transition-colors"
                    />
                </div>
                <div>
                    <select
                        value={selectedCategory}
                        onChange={(e) => setSelectedCategory(e.target.value)}
                        className="w-full bg-gray-900/80 border border-gray-800 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:border-cyan-500/50 transition-colors cursor-pointer"
                    >
                        <option value="All">All Categories</option>
                        {CATEGORY_OPTIONS.map(cat => (
                            <option key={cat} value={cat}>{cat}</option>
                        ))}
                    </select>
                </div>
            </div>

            {/* Items Grid */}
            {loading ? (
                <div className="text-center py-16 text-gray-400 space-y-3">
                    <div className="animate-spin w-8 h-8 border-2 border-cyan-400 border-t-transparent rounded-full mx-auto" />
                    <p className="text-sm">Loading Catalogue Items...</p>
                </div>
            ) : filteredItems.length === 0 ? (
                <div className="text-center py-16 bg-gray-900/40 rounded-2xl border border-gray-800 space-y-4">
                    <ShoppingBag className="w-12 h-12 text-gray-600 mx-auto" />
                    <div>
                        <h3 className="text-lg font-semibold text-gray-300">No Items Found</h3>
                        <p className="text-sm text-gray-500 mt-1">Click "Add Catalogue Item" above to add your first item!</p>
                    </div>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {filteredItems.map(item => (
                        <div key={item.id} className="bg-gray-900/80 border border-gray-800 hover:border-cyan-500/40 rounded-2xl overflow-hidden flex flex-col justify-between transition-all duration-300 shadow-xl group">
                            <div>
                                {/* Image Box - Dual Layer Uncropped Display */}
                                <div className="relative h-48 w-full overflow-hidden bg-gray-950 flex items-center justify-center p-2 border-b border-gray-800/80 group">
                                    <img 
                                        src={item.image_url} 
                                        alt={item.name}
                                        className="absolute inset-0 w-full h-full object-cover blur-2xl opacity-35 scale-125 transition-transform duration-700 group-hover:scale-150 pointer-events-none"
                                        onError={(e) => { e.target.style.display = 'none'; }}
                                    />
                                    <img 
                                        src={item.image_url} 
                                        alt={item.name}
                                        className="relative z-10 max-h-full max-w-full object-contain rounded-lg drop-shadow-2xl transition-transform duration-500 group-hover:scale-105"
                                        onError={(e) => { e.currentTarget.onerror = null; if (!e.currentTarget.src.endsWith("/dragon_logo.png")) e.currentTarget.src = "/dragon_logo.png"; }}
                                    />
                                    <div className="absolute top-2.5 left-2.5 z-20 bg-gray-950/90 backdrop-blur-md px-2.5 py-1 rounded-full text-xs font-semibold text-cyan-300 border border-cyan-500/30 flex items-center gap-1.5 shadow-lg">
                                        <Tag size={12} />
                                        {item.category || 'General'}
                                    </div>

                                    {/* Dual Currency Price Badge */}
                                    <div className={`absolute top-2.5 right-2.5 z-20 bg-gray-950/90 backdrop-blur-md px-3 py-1 rounded-full text-xs font-bold border flex items-center gap-1 shadow-lg ${
                                        item.currency === 'INR' 
                                            ? 'text-emerald-300 border-emerald-500/40' 
                                            : 'text-amber-300 border-amber-400/40'
                                    }`}>
                                        {item.currency === 'INR' ? (
                                            <>
                                                <IndianRupee size={13} className="text-emerald-400" />
                                                <span>₹{Number(item.price_coins).toLocaleString()} INR</span>
                                            </>
                                        ) : (
                                            <>
                                                <Coins size={14} className="text-amber-400" />
                                                <span>{Number(item.price_coins).toLocaleString()} LSR Coins</span>
                                            </>
                                        )}
                                    </div>
                                </div>

                                <div className="p-5 space-y-2">
                                    <h3 className="text-lg font-bold text-white group-hover:text-cyan-300 transition-colors line-clamp-1">
                                        {item.name}
                                    </h3>
                                    <p className="text-xs text-gray-400 line-clamp-2 leading-relaxed">
                                        {item.description || 'No description provided.'}
                                    </p>
                                </div>
                            </div>

                            <div className="p-5 pt-0 flex items-center gap-3">
                                <button
                                    onClick={() => openEditModal(item)}
                                    className="flex-1 py-2 px-3 bg-gray-800 hover:bg-gray-700 text-cyan-300 hover:text-white rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors border border-gray-700"
                                >
                                    <Edit3 size={14} />
                                    Edit Item
                                </button>
                                <button
                                    onClick={() => setDeletingId(item.id)}
                                    className="py-2 px-3 bg-rose-950/40 hover:bg-rose-900/60 text-rose-300 hover:text-rose-200 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors border border-rose-800/40"
                                >
                                    <Trash2 size={14} />
                                    Delete
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* REACT PORTAL: Add / Edit Modal Rendered Directly to document.body */}
            {isModalOpen && <DialogPortal label={editingItem ? 'Edit catalogue item' : 'Add catalogue item'} onClose={closeEditor}>
                <div 
                    className="fixed inset-0 z-[999999] flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-fade-in overflow-y-auto"
                    onClick={closeEditor}
                >
                    <div 
                        className="bg-gray-900 border border-cyan-500/30 rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-5 max-h-[85vh] overflow-y-auto relative z-[1000000] my-auto"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-center justify-between border-b border-gray-800 pb-4">
                            <h3 className="text-xl font-bold text-white flex items-center gap-2">
                                <ShoppingBag className="text-cyan-400" size={22} />
                                {editingItem ? 'Edit Catalogue Item' : 'Add New Item to Catalogue'}
                            </h3>
                            <button aria-label="Close editor" disabled={submitting} onClick={closeEditor} className="text-gray-400 hover:text-white transition-colors">
                                <X size={20} />
                            </button>
                        </div>

                        {/* Modal-scoped Error Banner */}
                        {modalError && (
                            <div className="p-3.5 bg-rose-950/60 border border-rose-500/50 rounded-xl flex items-center justify-between text-rose-300 text-xs font-semibold animate-shake">
                                <div className="flex items-center gap-2.5">
                                    <AlertCircle size={16} className="text-rose-400 flex-shrink-0" />
                                    <span>{modalError}</span>
                                </div>
                                <button onClick={() => setModalError(null)} className="text-rose-400 hover:text-white">
                                    <X size={14} />
                                </button>
                            </div>
                        )}

                        <form onSubmit={handleSubmit}>
                            <fieldset disabled={submitting} className="space-y-4 min-w-0">
                            <div>
                                <label className="block text-xs font-bold text-gray-300 uppercase tracking-wider mb-1.5">
                                    Item Name <span className="text-rose-400">*</span>
                                </label>
                                <input
                                    type="text"
                                    required
                                    placeholder="e.g. Pegassi Zorrusso (Custom Import Car)"
                                    maxLength={255}
                                    value={formData.name}
                                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                                    className="w-full bg-gray-950 border border-gray-800 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:border-cyan-500/60"
                                />
                            </div>

                            {/* Dual Currency & Price Selection */}
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-bold text-gray-300 uppercase tracking-wider mb-1.5">
                                        Currency <span className="text-rose-400">*</span>
                                    </label>
                                    <select
                                        value={formData.currency}
                                        onChange={(e) => setFormData({ ...formData, currency: e.target.value })}
                                        className="w-full bg-gray-950 border border-gray-800 rounded-xl px-3 py-2.5 text-sm text-white focus:outline-none focus:border-cyan-500/60 cursor-pointer"
                                    >
                                        <option value="LSR_COINS">LSR Coins (🪙)</option>
                                        <option value="INR">Indian Rupee (₹ INR)</option>
                                    </select>
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-gray-300 uppercase tracking-wider mb-1.5">
                                        {formData.currency === 'INR' ? 'Price (₹ INR)' : 'Price (LSR Coins)'} <span className="text-rose-400">*</span>
                                    </label>
                                    <div className="relative">
                                        {formData.currency === 'INR' ? (
                                            <IndianRupee className="absolute left-3 top-1/2 -translate-y-1/2 text-emerald-400" size={16} />
                                        ) : (
                                            <Coins className="absolute left-3 top-1/2 -translate-y-1/2 text-amber-400" size={16} />
                                        )}
                                        <input
                                            type="number"
                                            min="0" max="2147483647" step="1"
                                            required
                                            placeholder="500"
                                            value={formData.price_coins}
                                            onChange={(e) => setFormData({ ...formData, price_coins: e.target.value })}
                                            className="w-full bg-gray-950 border border-gray-800 rounded-xl pl-9 pr-3 py-2.5 text-sm text-white focus:outline-none focus:border-cyan-500/60"
                                        />
                                    </div>
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-gray-300 uppercase tracking-wider mb-1.5">
                                    Category
                                </label>
                                <select
                                    value={formData.category}
                                    onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                                    className="w-full bg-gray-950 border border-gray-800 rounded-xl px-3 py-2.5 text-sm text-white focus:outline-none focus:border-cyan-500/60 cursor-pointer"
                                >
                                    {CATEGORY_OPTIONS.map(cat => (
                                        <option key={cat} value={cat}>{cat}</option>
                                    ))}
                                </select>
                            </div>

                            {/* Direct Photo Upload / URL Option */}
                            <div className="space-y-3 p-4 bg-gray-950 rounded-xl border border-gray-800">
                                <label className="block text-xs font-bold text-cyan-400 uppercase tracking-wider">
                                    Item Photo Upload <span className="text-rose-400">*</span>
                                </label>
                                
                                {/* Upload Button */}
                                <div>
                                    <label className="flex items-center justify-center gap-2 p-3 bg-gray-900 hover:bg-gray-800 border border-dashed border-cyan-500/40 rounded-xl cursor-pointer text-xs font-semibold text-gray-300 hover:text-white transition-colors">
                                        <Upload size={16} className="text-cyan-400" />
                                        <span>Choose Photo File from Computer</span>
                                        <input
                                            disabled={submitting}
                                            type="file"
                                            accept="image/png,image/jpeg,image/webp"
                                            onChange={handleFileChange}
                                            className="hidden"
                                        />
                                    </label>
                                    <p className="text-[11px] text-gray-500 mt-1 text-center">
                                        PNG, JPEG or WebP up to 5 MiB. Uploads when you save.
                                    </p>
                                </div>

                                <div className="flex items-center gap-2 my-2">
                                    <div className="flex-1 h-px bg-gray-800" />
                                    <span className="text-[10px] text-gray-500 uppercase font-bold">OR PASTE URL</span>
                                    <div className="flex-1 h-px bg-gray-800" />
                                </div>

                                {/* URL Input */}
                                <div className="relative">
                                    <ImageIcon className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
                                    <input
                                        type="url" maxLength={500}
                                        placeholder="https://res.cloudinary.com/.../image.png"
                                        value={formData.image_url}
                                        onChange={(e) => {
                                            setFormData({ ...formData, image_url: e.target.value });
                                            setSelectedFile(null);
                                            setImagePreview(validateImageUrl(e.target.value) ? e.target.value : '');
                                        }}
                                        className="w-full bg-gray-900 border border-gray-800 rounded-xl pl-9 pr-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500/60"
                                    />
                                </div>
                            </div>

                            {/* Live Image Preview */}
                            {imagePreview && (
                                <div className="p-3 bg-gray-950 rounded-xl border border-gray-800 space-y-2">
                                    <span className="text-xs font-semibold text-gray-400 block">Photo Preview:</span>
                                    <div className="h-36 w-full rounded-lg overflow-hidden bg-gray-900 border border-cyan-500/20">
                                        <img 
                                            src={imagePreview}
                                            alt="Preview"
                                            className="w-full h-full object-cover"
                                            onError={(e) => { e.currentTarget.onerror = null; if (!e.currentTarget.src.endsWith("/dragon_logo.png")) e.currentTarget.src = "/dragon_logo.png"; }}
                                        />
                                    </div>
                                </div>
                            )}

                            <div>
                                <label className="block text-xs font-bold text-gray-300 uppercase tracking-wider mb-1.5">
                                    Item Description (Optional)
                                </label>
                                <textarea
                                    rows="3" maxLength={10000}
                                    placeholder="Describe features, stats, speed, or perk details..."
                                    value={formData.description}
                                    onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                                    className="w-full bg-gray-950 border border-gray-800 rounded-xl p-3 text-sm text-white placeholder-gray-600 focus:outline-none focus:border-cyan-500/60"
                                />
                            </div>

                            {uploadingStatus && (
                                <div className="p-3 bg-cyan-950/40 border border-cyan-500/30 rounded-xl flex items-center gap-2 text-cyan-300 text-xs font-semibold animate-pulse">
                                    <Loader2 size={16} className="animate-spin" />
                                    <span>{uploadingStatus}</span>
                                </div>
                            )}

                            <div className="flex items-center justify-end gap-3 pt-3 border-t border-gray-800">
                                <button
                                    type="button"
                                    onClick={closeEditor}
                                    className="px-4 py-2 bg-gray-800 hover:bg-gray-700 text-gray-300 text-sm font-semibold rounded-xl transition-colors"
                                >
                                    Cancel
                                </button>
                                <AnimatedButton
                                    type="submit"
                                    disabled={submitting}
                                    className="bg-cyan-500 hover:bg-cyan-400 px-6 py-2 text-sm font-semibold shadow-lg shadow-cyan-500/20"
                                >
                                    {submitting ? 'Uploading & Saving...' : editingItem ? 'Update Item' : 'Add Item'}
                                </AnimatedButton>
                            </div>
                            </fieldset>
                        </form>
                    </div>
                </div>
            </DialogPortal>}

            {/* Delete Confirmation Modal - Rendered to document.body */}
            {deletingId && <DialogPortal label="Confirm item deletion" onClose={closeDelete}>
                <div 
                    className="fixed inset-0 z-[999999] flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-fade-in overflow-y-auto"
                    onClick={closeDelete}
                >
                    <div 
                        className="bg-gray-900 border border-rose-500/30 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4 relative z-[1000000] my-auto"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-center gap-3 text-rose-400">
                            <AlertCircle size={28} />
                            <h3 className="text-lg font-bold text-white">Confirm Item Deletion</h3>
                        </div>
                        <p className="text-sm text-gray-300 leading-relaxed">
                            Are you sure you want to remove this item from the Catalogue? This action cannot be undone.
                        </p>
                        <div className="flex items-center justify-end gap-3 pt-3">
                            <button
                                onClick={closeDelete}
                                className="px-4 py-2 bg-gray-800 hover:bg-gray-700 text-gray-300 text-sm font-semibold rounded-xl"
                            >
                                Cancel
                            </button>
                            <button
                                disabled={submitting} onClick={() => handleDelete(deletingId)}
                                className="px-5 py-2 bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold rounded-xl shadow-lg shadow-rose-600/20"
                            >
                                Yes, Delete Item
                            </button>
                        </div>
                    </div>
                </div>
            </DialogPortal>}
        </div>
    );
};

export default CatalogManagement;
